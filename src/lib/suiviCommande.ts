import { pool } from "./db";
import { listerPieces } from "./piecesJointes";
import { motsCles, normaliser } from "./recherche";

// ---------------------------------------------------------------------------
// Appel du backend « preparation » : GET /api/verifyOrder/{commande}/{email}/{codePostal}
// ---------------------------------------------------------------------------

/** Adresse et clé du backend (côté serveur uniquement : jamais envoyées au navigateur). */
function configuration(): { url: string; cle: string } | null {
  const url = (process.env.PREPARATION_API_URL ?? process.env.NEXT_PUBLIC_API_URL_PREPARATION ?? "").trim();
  const cle = (process.env.PREPARATION_API_KEY ?? process.env.NEXT_PUBLIC_API_URL_PREPARATION_API_KEY ?? "").trim();
  return url ? { url: url.replace(/\/+$/, ""), cle } : null;
}

export function suiviConfigure(): boolean {
  return configuration() !== null;
}

/** Une ligne de l'historique de la commande (table « histories » du backend). */
interface Etape {
  status: string;
  created_at?: string | null;
  updated_at?: string | null;
}

export type ResultatSuivi =
  | {
      etat: "trouvee";
      numero: string;
      etapes: Etape[];
      transporteur: string | null;
      produits: string[];
      /** Numéro de colis confirmé par le backend (seulement si un numéro lui a été envoyé). */
      colis?: string | null;
    }
  | { etat: "en_preparation"; numero: string }
  | { etat: "introuvable"; message: string }
  | { etat: "erreur" };

const DELAI_MS = 10_000;

/** Interroge le backend pour une commande. Ne lève jamais d'exception. */
export async function verifierCommande(
  numero: string,
  email: string,
  codePostal: string,
  colis?: string,
): Promise<ResultatSuivi> {
  const config = configuration();
  if (!config) return { etat: "erreur" };

  // Avec un numéro de colis : GET /api/verifyOrder/{commande}/{email}/{codePostal}/{numeroDeColis}
  const url =
    `${config.url}/api/verifyOrder/${encodeURIComponent(numero)}/${encodeURIComponent(email)}/${encodeURIComponent(codePostal)}` +
    (colis ? `/${encodeURIComponent(colis)}` : "");
  try {
    const reponse = await fetch(url, {
      headers: { Accept: "application/json", "X-API-KEY": config.cle },
      signal: AbortSignal.timeout(DELAI_MS),
      cache: "no-store",
    });
    if (!reponse.ok) {
      console.error(`[suivi] Le backend a répondu ${reponse.status}.`);
      return { etat: "erreur" };
    }
    const corps = (await reponse.json()) as {
      success?: boolean;
      message?: string;
      status?: Etape[];
      order?: Record<string, unknown>;
      listProductOrder?: unknown;
      tracking_number?: unknown;
    };

    if (corps.success && Array.isArray(corps.status)) {
      const transporteur = typeof corps.order?.shipping_method === "string" ? corps.order.shipping_method : null;
      const suivi = corps.tracking_number;
      return {
        etat: "trouvee",
        numero,
        etapes: corps.status,
        transporteur,
        produits: nomsProduits(corps.listProductOrder),
        colis: typeof suivi === "string" || typeof suivi === "number" ? String(suivi).trim() || null : null,
      };
    }
    if (/en cours de pr[ée]paration/i.test(corps.message ?? "")) return { etat: "en_preparation", numero };
    return {
      etat: "introuvable",
      message:
        corps.message ??
        "Nous n'avons pas trouvé de commande correspondant à ces informations. Veuillez vérifier votre numéro de commande, votre email et votre code postal.",
    };
  } catch (e) {
    console.error("[suivi] Backend injoignable :", e instanceof Error ? e.message : e);
    return { etat: "erreur" };
  }
}

/** Entités HTML courantes des noms WooCommerce (« &amp; », « &#8217; »…). */
function decoderEntites(t: string): string {
  return t
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

/** Noms des produits de la commande (champ « listProductOrder » du backend). */
function nomsProduits(liste: unknown): string[] {
  if (!Array.isArray(liste)) return [];
  return liste.map((ligne) => {
    const p = (ligne ?? {}) as Record<string, unknown>;
    const produit = (p.product ?? {}) as Record<string, unknown>;
    const nom = [p.name, p.product_name, produit.name, p.libelle].find(
      (v): v is string => typeof v === "string" && v.trim() !== "",
    );
    const base = nom
      ? decoderEntites(nom)
          .replace(/\s+/g, " ")
          .replace(/\s*[-–]\s*Elyamaje\s*$/i, "") // « … - Elyamaje » répété sur chaque produit
          .trim()
      : `Produit réf. ${String(p.external_product_id ?? p.product_id ?? "?")}`;
    const quantite = Number(p.quantity);
    return quantite > 1 ? `${base} (×${quantite})` : base;
  });
}

// ---------------------------------------------------------------------------
// Mise en forme de la réponse
// ---------------------------------------------------------------------------

/*
 * Logique des statuts (table « histories » du backend) :
 *  - aucun statut     → commande bien reçue, en cours de préparation
 *  - « prepared »     → commande préparée chez nous
 *  - « finished »     → commande expédiée (l'emporte sur « prepared »)
 */
type Avancement = "recue" | "preparee" | "expediee";

function avancement(etapes: Etape[]): Avancement {
  const statuts = new Set(etapes.map((e) => String(e.status ?? "").toLowerCase()));
  if (statuts.has("finished")) return "expediee";
  if (statuts.has("prepared")) return "preparee";
  return "recue";
}

function dateDuJour(texte: string | null | undefined): string {
  if (!texte) return "";
  const d = new Date(texte.replace(" ", "T"));
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris", day: "numeric", month: "long" });
}

function nomTransporteur(methode: string | null): string | null {
  if (!methode) return null;
  const m = normaliser(methode);
  if (m.includes("chrono")) return "Chronopost";
  if (m.includes("colissimo") || m.includes("lpc")) return "Colissimo";
  return null;
}

/**
 * Marqueur placé en tête de la réponse : le chat affiche alors le premier paragraphe
 * dans une carte colorée (bleu : chez nous, vert : expédiée, rouge : problème).
 */
export type EtatCarte = Avancement | "introuvable" | "erreur";
export const carte = (etat: EtatCarte, texte: string) => `[[suivi:${etat}]]\n${texte}`;

const AUTRE_QUESTION = "\n\nAvez-vous une autre question ?";

export function texteResultat(resultat: ResultatSuivi): string {
  switch (resultat.etat) {
    case "trouvee": {
      const n = `Votre commande n° **${resultat.numero}**`;
      const etat = avancement(resultat.etapes);
      if (etat === "recue") return texteResultat({ etat: "en_preparation", numero: resultat.numero });
      if (etat === "preparee") {
        return carte("preparee", `${n} est **préparée** chez nous : elle sera expédiée très prochainement.`) + AUTRE_QUESTION;
      }
      // Expédiée : date de l'étape « finished » et transporteur, s'ils sont connus.
      const expedition = resultat.etapes.find((e) => String(e.status).toLowerCase() === "finished");
      const date = dateDuJour(expedition?.created_at ?? expedition?.updated_at);
      const transporteur = nomTransporteur(resultat.transporteur);
      return (
        carte(
          "expediee",
          `${n} a été **expédiée**${date ? ` le ${date}` : ""}${transporteur ? ` par **${transporteur}**` : ""} : ` +
            "vous la recevrez dans quelques jours.",
        ) + AUTRE_QUESTION
      );
    }
    case "en_preparation":
      return (
        carte(
          "recue",
          `Votre commande n° **${resultat.numero}** est **bien reçue** et **en cours de préparation**. ` +
            "Vous recevrez un e-mail dès son expédition.",
        ) + AUTRE_QUESTION
      );
    case "introuvable":
      return carte("introuvable", resultat.message);
    case "erreur":
      return (
        carte("erreur", "Désolée, je ne parviens pas à consulter le suivi des commandes pour le moment.") +
        "\n\nVoulez-vous que je vous mette en relation avec une conseillère ?"
      );
  }
}

// ---------------------------------------------------------------------------
// Dialogue dans le chat : numéro de commande → e-mail → code postal → réponse
// ---------------------------------------------------------------------------

/** Produit manquant ou endommagé : même dialogue, puis liste des produits à cocher. */
export type Motif = "manquant" | "endommage" | "remboursement";

interface EtatSuivi {
  etape: "numero" | "email" | "cp" | "colis" | "produits" | "pieces";
  numero?: string;
  email?: string;
  cp?: string;
  /** Numéro de suivi du colis reçu, vérifié par le backend (remboursement). */
  colis?: string;
  essais: number;
  motif?: Motif;
}

/** Réponse du dialogue : un texte, ou « passer la main à une conseillère ». */
export type ReponseSuivi = { texte: string } | { transmettre: true } | null;

const CONTEXTE_PRODUIT =
  /\b(produit|produits|article|articles|commande|commandes|colis|paquet|carton|boite|flacon|flacons|vernis|pot|pots|bouteille|tube|tubes|lampe|kit|coffret|recu|recue|livre|livree|livraison|reception)\b/;
const MANQUANT =
  /\b(manque|manquent|manquant|manquante|manquants|manquantes|incomplet|incomplete|oublie|oubliee|oublies)\b|\b(pas|jamais) (recu|trouve|vu) (un|le|la|les|mon|ma|mes|certains|tous|toutes|l|des|un des)\b|\bpas dans (ma|mon|le|la) (commande|colis|paquet|carton)\b/;
const ENDOMMAGE =
  /\b(endommage\w*|abime\w*|abim\w*|casse|cassee|casses|cassees|brise\w*|fissure\w*|ecrase\w*|renverse\w*|fuit|fuite|coule|defectueu\w*|detruit\w*|deteriore\w*|mauvais etat)\b/;

// Autres façons de dire qu'un produit manque : « un produit ne figure pas », « il n'y a pas tous les produits »,
// « je n'ai pas tout reçu », « reçu sans le top coat », « qu'une partie de ma commande »…
const ARTICLE = "(un|une|le|la|les|l|mon|ma|mes|tous|toutes|tout|des|certains|un des|une des)";
const MANQUANT_AUTRES = new RegExp(
  [
    "\\bn y (est|sont|etait|etaient) pas\\b",
    `\\bn y (a|avait) pas ${ARTICLE}\\b`,
    "\\bpas (tout|tous|toutes) (recu|eu|les produits|les articles|mes produits|mes articles|ma commande|mon colis)\\b",
    "\\b(absent|absente|absents|absentes)\\b",
    "\\b(recu|recue|arrive|arrivee|livre|livree|reception)\\b.*\\bsans (le|la|les|mon|ma|mes|l|un|une)\\b",
    "\\b(recu|recue|arrive|arrivee|livre|livree)\\b.*\\bmais pas (le|la|les|mon|ma|mes|l|tous|toutes|tout)\\b",
    "\\b(pas|plus) (complete|complet|entiere|entier)\\b",
    "\\b(n est|ne sont|n etait|n etaient) pas (la|dedans|present\\w*|inclus\\w*)\\b",
    `\\bje (n ai|n avais) pas (eu|recu|trouve|retrouve) ${ARTICLE}\\b`,
    "\\b(qu une|seulement une|juste une) partie\\b",
    "\\b\\d+ (produit|produits|article|articles) sur \\d+\\b",
    "\\bpas de [a-z0-9 ]{2,30} dans (ma|mon|le|la|les) (commande|colis|paquet|carton)\\b",
  ].join("|"),
);
// Formulations qui ne parlent d'un manque que si la cliente évoque sa commande ou son colis
// (« je ne trouve pas le produit sur le site » n'est pas un produit manquant).
const MANQUANT_SI_COMMANDE = new RegExp(
  "\\bne (figure|figurent|figurait|figuraient|se trouve|se trouvent|se trouvait|trouve|retrouve|vois) pas\\b" +
    `|\\b(je |j )?(ne |n )?(vois|voit|trouve|trouves|retrouve|retrouves|trouvons|voyons|jtrouve|jvois|jretrouve) (pas|plus|jamais|nulle part) ${ARTICLE}\\b` +
    "|\\b(figure|figurent|figurait|figuraient|apparait|apparaissent) (pas|plus)\\b" +
    `|\\b(ou est|ou sont|ou est passe|ou sont passes|ou est passee) ${ARTICLE}\\b.*\\b(dans|de) (ma|mon|la|le) (commande|colis|paquet|carton)\\b`,
);
const CONTEXTE_COMMANDE =
  /\b(commande|commandes|colis|paquet|carton|boite|recu|recue|livre|livree|livraison|reception|dedans|arrive|arrivee)\b/;

/** « Il manque un produit », « je ne vois pas un produit dans ma commande », « produit endommagé »… */
export function demandeProbleme(message: string): Motif | null {
  const n = normaliser(message);
  if (!CONTEXTE_PRODUIT.test(n)) return null;
  // « Je n'ai pas reçu les informations / le mail / ma facture » : ce n'est pas un produit.
  if (PAS_RECU_AUTRE_CHOSE.test(n) && !/\b(manque|manquant\w*|un produit|un article)\b/.test(n)) return null;
  // « Je n'ai pas reçu mon numéro de suivi » : c'est un suivi de commande, pas un produit manquant.
  if (PARLE_DU_SUIVI.test(n) && !/\b(manque|manquant\w*|un produit|un article|abime\w*|casse\w*|endommag\w*)\b/.test(n)) {
    return null;
  }
  // « Je n'ai pas reçu ma commande / mon colis » : c'est un suivi de livraison, pas un produit manquant.
  if (
    /\b(pas|jamais|toujours pas|rien) (encore )?(recu|eu) (ma|mon|mes|la|le|les) (commande|commandes|colis|paquet|livraison|cde)\b/.test(n) &&
    !/\b(manque|manquant\w*|un produit|un article|tous les|tout)\b/.test(n)
  ) {
    return null;
  }
  if (ENDOMMAGE.test(n)) return "endommage";
  if (MANQUANT.test(n) || MANQUANT_AUTRES.test(n)) return "manquant";
  // (« je trouve pas ma commande dans mon compte » : c'est la commande qui est cherchée, pas un produit.)
  const commandeCherchee = /\b(vois|trouve|retrouve|jtrouve|jvois) (pas|plus) (ma|mon|mes|la|le) (commande|commandes|colis|paquet)\b/;
  if (MANQUANT_SI_COMMANDE.test(n) && CONTEXTE_COMMANDE.test(n) && !commandeCherchee.test(n)) return "manquant";
  return null;
}

// Demande de remboursement : « je veux être remboursée », « remboursez-moi », « demande de remboursement »…
// (Pas les questions d'information : « quel est le délai de remboursement ? » reste à la FAQ.)
const REMBOURSEMENT =
  /\b(rembourse|remboursee|remboursez|rembourser|remboursement|remboursements|rembourses|remboursees|remboursiez|rembours)\b/;
const DEMANDE_REMBOURSEMENT = new RegExp(
  [
    "\\b(je |j )?(veux|voudrais|souhaite|souhaiterais|aimerais|demande|exige|desire|veut|voudrait|souhaitons|voulons|aimerions)\\b.*\\brembours",
    "\\b(etre|me faire|me|nous|nous faire) rembours",
    "\\bremboursez (moi|nous)\\b",
    "\\b(demande|demander|obtenir|faire|effectuer|lancer|avoir|recuperer|percevoir) (de |d |un |une |mon |le |la |ma )?(remboursement|rembourse)",
    "\\b(remboursement|rembourser) (de |d |du |des )?(ma|mon|mes|la|le|les|cette|ce|ces) (commande|commandes|colis|produit|produits|article|articles|achat|achats|retour)\\b",
    "\\b(j ai|jai|on a|nous avons) (renvoye|retourne|reexpedie|renvoyer|retourner)\\b.*\\b(commande|colis|produit|produits|article|articles|paquet)\\b",
    "\\b(ou en est|ou en sont|quand vais je etre|quand serai je|toujours pas ete|pas encore ete|toujours pas) .*rembours",
  ].join("|"),
);

/** « Je veux être remboursée », « remboursez-moi », « j'ai renvoyé le colis »… */
export function demandeRemboursement(message: string): boolean {
  const n = normaliser(message);
  if (/^(quel|quels|quelle|quelles|combien|comment fonctionne|comment se passe|c est quoi)\b/.test(n) && !/\bme\b/.test(n)) {
    return false;
  }
  return DEMANDE_REMBOURSEMENT.test(n) && (REMBOURSEMENT.test(n) || /\b(renvoye|retourne|reexpedie)\b/.test(n));
}

// « Je veux renvoyer / retourner ma commande », « comment retourner un produit », « faire un retour »…
const VEUT_RETOURNER =
  /\b(je veux|je voudrais|j aimerais|je souhaite|je souhaiterais|je compte|je dois|comment|puis je|je peux|est ce que je peux|possible de|peut on|on peut|veux|voudrais|souhaite)\b.*\b(renvoyer|retourner|rendre|retour|faire un retour)\b/;
const OBJET_DU_RETOUR =
  /\b(commande|commandes|colis|paquet|produit|produits|article|articles|achat|achats|kit|coffret|lampe|ponceuse|vernis|flacon|flacons)\b/;

/** « Je n'ai pas reçu les informations / de mail / ma facture / de réponse »… : autre chose qu'un produit. */
const PAS_RECU_AUTRE_CHOSE =
  /\b(pas|jamais|toujours pas|rien|aucun|aucune) (encore )?(recu |eu )?(de|d |les |la |le |l |mes |mon |ma |aucun |aucune |un |une )?(information|informations|info|infos|mail|mails|email|emails|e mail|confirmation|facture|factures|code|codes|lien|liens|sms|message|messages|reponse|reponses|nouvelle|nouvelles|retour de votre part|appel|rappel)\b/;

const SANS_INFOS =
  /\b(je (n |ne )?(ai|l ai|les ai|en ai) (pas|plus|aucune?|rien)|j ai (pas|plus|aucune?|rien)|j l ai pas|je (ne )?(sais|connais|trouve|retrouve|vois|me souviens|me rappelle|rappelle) (pas|plus|rien)|je sais pas|jsp|aucune idee|pas d idee|pas la moindre idee|je (l ai|les ai) (perdu|perdue|perdus|supprime|supprimee?s?|efface)|perdu (le|mon|ma|mes|l)|(je (ne )?)?(m en )?souviens plus|pas sous la main|pas avec moi)\b/;

/** La cliente répond qu'elle n'a pas l'information demandée (sans la donner dans le même message). */
// « Je vais chercher », « je suis en train de retrouver les infos », « je regarde dans mes mails », « un instant »…
const VA_CHERCHER = new RegExp(
  [
    "\\bje vais (aller |le |la |les |l |)?(chercher|rechercher|regarder|voir|verifier|checker|fouiller|retrouver|trouver|recuperer|consulter|ouvrir)\\b",
    "\\bj ?vais (chercher|regarder|voir|verifier|retrouver)\\b",
    "\\bje (suis )?(en train|entrain) de (chercher|rechercher|regarder|verifier|retrouver|fouiller|consulter|trouver)\\b",
    "\\bje (regarde|cherche|recherche|verifie|check|fouille|consulte|retrouve)\\b.{0,25}\\b(mail|mails|email|emails|e mail|messagerie|boite|commande|numero|confirmation|facture|info|infos|information|informations|code|telephone|portable|compte|spam|spams)\\b",
    "^(ok |okay |oki |d accord |oui |ah |alors |)?(je (le |la |les |l |)?(regarde|cherche|recherche|verifie|check|retrouve))( ca)?( tout de suite| de suite| maintenant)?$",
    "\\b(laissez|laisse) moi\\b",
    "\\b(un|une|1|2|deux|quelques|petite|petit) (instant|instants|moment|minute|minutes|min|seconde|secondes|sec)\\b",
    "\\b(attendez|patientez|attends moi|patiente)\\b",
    "\\bje reviens\\b",
    "\\bje vous (redis|reviens|recontacte|tiens au courant)\\b",
  ].join("|"),
);

/** La cliente va chercher ses informations (« ok je vais chercher », « je regarde dans mes mails »…). */
export function vaChercher(message: string): boolean {
  // Elle donne déjà un numéro ou un e-mail : ce n'est pas une attente.
  if (/\d{3,}|@/.test(message)) return false;
  const n = normaliser(message).trim();
  if (!n || sansLesInformations(message)) return false;
  return VA_CHERCHER.test(n);
}

// Mots qui peuvent accompagner « je vais chercher » sans changer le sens.
const MOTS_DE_RECHERCHE = new Set(
  ("ok okay oki d accord oui ah alors bon bien merci beaucoup je j vais jvais aller le la les l ca cela tout de suite " +
    "maintenant voir revoir chercher rechercher regarder verifier checker check fouiller retrouver trouver recuperer " +
    "consulter ouvrir suis en train entrain regarde cherche recherche verifie fouille consulte retrouve dans sur mes mon ma " +
    "mail mails email emails e messagerie boite spam spams commande numero confirmation info infos information informations " +
    "code un une instant instants moment minute minutes min seconde secondes sec deux quelques petit petite laissez laisse " +
    "moi attendez patientez attends patiente reviens vous redis recontacte tiens au courant et puis svp s il plait " +
    "madame monsieur ce cette des du de").split(" "),
);

/** « Je vais chercher », « je vais voir », « un instant »… et rien d'autre (pas « je vais chercher un vernis »). */
export function vaChercherSeulement(message: string): boolean {
  if (!vaChercher(message)) return false;
  return normaliser(message).split(" ").filter(Boolean).every((m) => MOTS_DE_RECHERCHE.has(m));
}

export function sansLesInformations(message: string): boolean {
  const n = normaliser(message);
  if (/\d{3,}|@/.test(message)) return false; // elle donne quand même un numéro ou un e-mail
  if (/\b(compris|comprends|recu|reçu|eu de reponse)\b/.test(n)) return false;
  return SANS_INFOS.test(n);
}

/** « numéro de suivi », « lien de suivi », « mail de suivi », « n° de tracking »… */
const PARLE_DU_SUIVI =
  /\b(numero|num|no|n|lien|mail|email|e mail|code|sms|message) (de |du )?(suivi|tracking)\b|\btracking\b/;

/** La cliente veut renvoyer ou retourner une commande (sans parler encore de remboursement). */
export function demandeRetour(message: string): boolean {
  const n = normaliser(message);
  if (demandeRemboursement(message)) return false;
  return (VEUT_RETOURNER.test(n) && OBJET_DU_RETOUR.test(n)) || /\b(faire|effectuer) un retour\b/.test(n);
}

/** Choix cliquable ajouté après la réponse : le clic envoie la phrase qui lance le parcours de remboursement. */
export const PROPOSITION_REMBOURSEMENT = "Vous souhaitez un remboursement ?\n▸ Je souhaite un remboursement";

/** Ajoute la proposition de remboursement à une réponse (avant « Parler à une conseillère » s'il est là). */
export function ajouterPropositionRemboursement(texte: string): string {
  if (texte.includes(PROPOSITION_REMBOURSEMENT)) return texte;
  const conseillere = "\n▸ Parler à une conseillère";
  const i = texte.indexOf(conseillere);
  return i >= 0
    ? `${texte.slice(0, i)}\n\n${PROPOSITION_REMBOURSEMENT}${texte.slice(i)}`
    : `${texte}\n\n${PROPOSITION_REMBOURSEMENT}`;
}

const MOTS_MOTIF: Record<Exclude<Motif, "remboursement">, string> = { manquant: "manquants", endommage: "endommagés" };

/** Liste à cocher : « [[produits:motif:numero]] », une phrase, puis une ligne « - » par produit. */
function listeProduits(motif: Exclude<Motif, "remboursement">, numero: string, produits: string[]): string {
  return (
    `[[produits:${motif}:${numero}]]\n` +
    `Voici les produits de votre commande n° **${numero}**. Cochez le ou les produits **${MOTS_MOTIF[motif]}**, ` +
    "puis validez : je vous passe à une conseillère.\n" +
    produits.map((p) => `- ${p}`).join("\n")
  );
}

const ESSAIS_MAX = 3;

// « Je veux suivre ma commande », « j'ai passé commande chez vous », « où en est ma commande »…
// (Pas « comment passer commande » ni « modifier ma commande ».)
const DEMANDE_SUIVI =
  /\b(suivre|suivi|suivis|tracker|traquer) (de |d )?(ma|mes|la|une|mon|le) (commande|commandes|colis|cde)\b|\b(ou|quand) (en est|est|sont|arrive|arrivera|en sont) (ma|mes|mon|la) (commande|commandes|colis)\b|\b(etat|statut|avancement|nouvelles) (de |d )?(ma|mes|mon) (commande|commandes|colis)\b|\bj ai (passe|fait|effectue) (une |ma )?commande\b|\b(ma|mon) (commande|colis) (n est|est) (toujours )?(pas )?(arrivee?|livree?|partie?|expediee?|recue?)\b|\bje (n ai|ai) (toujours )?(pas|rien) (encore )?recu (ma|mon|mes) (commande|colis)\b|\b(il|elle) est ou (ma|mon) (commande|colis)\b|\b(ou|quand) (est|sont) (passee?s?|parti|partie) (ma|mon|mes) (commande|colis)\b|^(le )?suivi (de |d )?(la |ma |mon |du |une )?(commande|colis|livraison)s?$|\bou en (est|sont) (ma|mes|mon|la) (livraison|expedition|envoi)s?\b|\bquand (vais je|je vais|est ce que je vais|est ce que je vais|je vais pouvoir) (recevoir|avoir) (ma|mon|mes) (commande|colis)\b|\bnumero de suivi\b|\bj ai commande\b/;

// Règle large : « ma commande / mon colis / ma livraison » (ou « j'ai commandé ») + un mot d'attente ou de statut…
const COMMANDE_PASSEE =
  /\b((ma|mon|mes|notre|nos) (commande|commandes|colis|paquet|paquets|livraison|livraisons|cde|achat|achats|commende)|j ai (commande|achete|paye|passe commande|valide ma commande)|commande (passee|effectuee|faite|validee|payee))\b/;
const ATTENTE =
  /\b(attend|attends|attendre|attente|j attends|arrive|arrivee|arriver|arrivera|recu|recue|recus|recois|recevoir|recevrai|livre|livree|livrer|livraison|expedie|expediee|envoye|envoyee|parti|partie|retard|en retard|toujours|rien|quand|ou|statut|suivi|suivre|nouvelle|nouvelles|bloque|bloquee|avance|avancement|traite|traitee|delai|combien de temps|jours|semaine|semaines|depuis)\b/;
const SUJET_QUI_A_COMMANDE = "(j ai|jai|j avais|j avait|on a|on avait|nous avons|nous avions)";
const COMMANDE_EFFECTUEE = new RegExp(
  `\\b${SUJET_QUI_A_COMMANDE} (deja )?(passe|passer|passee|passez|passes|fait|fais|faite|effectue|effectuer|effectuee|valide|valider|validee|paye|payer|payee|regle|regler) (une |ma |la |notre |des |mes |un )?(commande|commandes|cde)\\b` +
    `|\\b${SUJET_QUI_A_COMMANDE} (deja )?(commande|commander|commandee|commandes|achete|acheter|achetee|achetes)\\b` +
    `|\\b(ma|mon|notre|la) (commande|cde) (passee|effectuee|faite|validee|payee)\\b`,
);
// … sauf si la cliente parle d'autre chose (la FAQ y répond) : annuler, facture, retour, produit manquant…
const AUTRE_SUJET =
  /\b(annul\w*|modifi\w*|changer|factur\w*|retour\w*|retourner|rembours\w*|echang\w*|manque\w*|manquant\w*|abime\w*|casse\w*|endommage\w*|erreur|mauvais\w*|code promo|promo|reduction|points|fidelite|comment (passer|faire une) commande|frais|tarif\w*|prix|cout\w*)\b/;

const VOIR_COMMANDE =
  /\b(voir|revoir|consulter|afficher|regarder|verifier|checker|acceder a|retrouver|connaitre|savoir|suivre|avoir des nouvelles de|ou trouver)( \S+){0,2}? (ma|mes|mon|la|les) (derniere |dernieres |)commandes?\b|\b(info|infos|information|informations|renseignement|renseignements|nouvelles|details|detail|point|precisions|historique) (sur|de|des|concernant|a propos de|pour) (ma|mes|mon|la) (derniere |dernieres |)commandes?\b|^(ma|mes|voir ma|voir mes) (derniere |)commandes?$/;

const INFOS_COMMANDE =
  "(numero|num|no|reference|ref|info|infos|information|informations|coordonnees|details|mail|email|e mail|adresse mail|adresse e mail|code postal|cp)";
const PROPOSE_INFOS = new RegExp(
  `\\b(je|j|on|puis je|dois je|est ce que je|faut il que je|je peux|je dois|je vais|peux je) (vous |te |)(communique|communiquer|donne|donner|envoie|envoyer|transmets|transmet|transmettre|passe|passer|fournis|fournir|ecris|ecrire|indique|indiquer|laisse|laisser|mets|mettre|renseigne|renseigner) (vous |te |)(le |mon |la |ma |les |mes |l |votre |vos |)${INFOS_COMMANDE}\\b` +
    `|\\b(voulez vous|vous voulez|tu veux|il vous faut|vous faut il|(avez vous |vous avez |)besoin (de|d)) (le |mon |ma |mes |la |les |l |)${INFOS_COMMANDE}\\b`,
);

/** « Je vous communique le numéro de commande ? », « vous voulez mon e-mail ? »… (sans encore le donner). */
export function proposeInfos(message: string): boolean {
  if (/\d{3,}|@/.test(message)) return false;
  const n = normaliser(message);
  if (/\b(telephone|portable|tel|mobile|carte|iban|rib)\b/.test(n)) return false;
  return PROPOSE_INFOS.test(n);
}

export function demandeSuivi(message: string): boolean {
  const n = normaliser(message);
  // « Je vous communique le numéro de commande ? » : oui, et on lance la vérification habituelle.
  if (proposeInfos(message)) return true;
  if (DEMANDE_SUIVI.test(n)) return true;
  // « Je n'ai pas reçu mon numéro de suivi », « aucun mail de suivi », « pas eu de lien de suivi »…
  if (PARLE_DU_SUIVI.test(n) && /\b(pas|jamais|aucun|aucune|rien|ou|donner|envoyer|avoir|obtenir|recevoir|besoin|veux|voudrais|aimerais|souhaite|souhaiterais|cherche|quel|quelle)\b/.test(n)) {
    return true;
  }
  // « Je veux voir ma commande », « consulter mes commandes », « des infos sur ma commande »…
  if (VOIR_COMMANDE.test(n)) return true;
  if (AUTRE_SUJET.test(n)) return false;
  // « Je n'ai toujours rien reçu », « j'ai rien reçu »
  if (/\b(rien|toujours pas|jamais) (recu|eu|arrive)\b/.test(n)) return true;
  // « J'ai passé une commande chez vous » (et ses fautes : « j'ai passer », « j'ai fais », « nous avons passé »…)
  if (COMMANDE_EFFECTUEE.test(n)) return true;
  return COMMANDE_PASSEE.test(n) && ATTENTE.test(n);
}

const EMAIL = /[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[a-z]{2,}/i;

function extraireEmail(message: string): string | null {
  return message.match(EMAIL)?.[0].replace(/[.)]+$/, "") ?? null;
}

/** Numéro de commande : des chiffres (« 2344 », « #93003 », « n° 12 445 »). */
function extraireNumero(message: string, contexteExige: boolean): string | null {
  const sansEmail = message.replace(EMAIL, " ");
  const motif = contexteExige
    ? /(?:commande|cde|n°|no|num(?:e|é)ro|#)\s*(?:n°|no|:)?\s*#?\s*(\d[\d ]{1,12}\d)/i
    : /#?\s*(\d[\d ]{1,12}\d|\d{1,2})/;
  const m = sansEmail.match(motif);
  return m ? m[1].replace(/\s+/g, "") : null;
}

function extraireCodePostal(message: string): string | null {
  return message.replace(EMAIL, " ").match(/\b(\d{4,5})\b/)?.[1] ?? null;
}

/**
 * Les informations données d'un coup dans une même phrase :
 * « 93003 zapo@yahoo.fr 13013 », « commande 93003, code postal 13013, zapo@yahoo.fr »…
 * Sans indication, on suit l'ordre demandé : d'abord le numéro de commande, puis le code postal.
 */
export function extraireTout(message: string, numeroConnu = false): { numero?: string; email?: string; cp?: string } {
  const infos: { numero?: string; email?: string; cp?: string } = {};
  const email = extraireEmail(message);
  if (email) infos.email = email;
  let reste = message.replace(EMAIL, " ");

  const cp = reste.match(/(?:code\s*postal|\bc\.?p\b\.?)\s*(?:est|:|=|de|du)?\s*(\d{4,5})\b/i);
  if (cp) {
    infos.cp = cp[1];
    reste = reste.replace(cp[0], " ");
  }
  const numero = reste.match(/(?:commande|\bcde\b|n°|\bno\b|num(?:e|é)ro|#)\s*(?:n°|no|:|est|de|du)?\s*#?\s*(\d+)/i);
  if (numero) {
    infos.numero = numero[1];
    reste = reste.replace(numero[0], " ");
  }
  for (const n of reste.match(/\d+/g) ?? []) {
    if (!infos.numero && !numeroConnu && n.length >= 3) infos.numero = n;
    else if (!infos.cp && /^\d{4,5}$/.test(n)) infos.cp = n;
  }
  return infos;
}

/** Ajoute à l'état les informations trouvées ; vrai si au moins deux ont été données d'un coup. */
function completer(etat: EtatSuivi, message: string): boolean {
  const infos = extraireTout(message, !!etat.numero);
  if ([infos.numero, infos.email, infos.cp].filter(Boolean).length < 2) return false;
  if (infos.numero) etat.numero = infos.numero;
  if (infos.email) etat.email = infos.email;
  if (infos.cp) etat.cp = infos.cp;
  return true;
}

async function lireEtat(conversationId: string): Promise<EtatSuivi | null> {
  const { rows } = await pool.query<{ suivi: EtatSuivi | null }>("SELECT suivi FROM conversations WHERE id = $1", [
    conversationId,
  ]);
  return rows[0]?.suivi ?? null;
}

async function ecrireEtat(conversationId: string, etat: EtatSuivi | null): Promise<void> {
  await pool.query("UPDATE conversations SET suivi = $2, maj_le = now() WHERE id = $1", [
    conversationId,
    etat ? JSON.stringify(etat) : null,
  ]);
}

const QUESTIONS: Record<EtatSuivi["etape"], string> = {
  produits: "Cochez le ou les produits concernés dans la liste ci-dessus.",
  pieces: "Ajoutez vos fichiers dans la carte ci-dessus, puis validez.",
  colis:
    "Quel est le **numéro de suivi du colis** que vous avez reçu ? Vous le trouverez dans l'e-mail d'expédition de votre commande.",
  numero: "Quel est votre **numéro de commande** ? Vous le trouverez dans l'e-mail de confirmation.",
  email: "Quelle est l'**adresse e-mail** utilisée pour la commande ?",
  cp: "Et quel est le **code postal** de l'adresse de facturation ?",
};

const ABANDON = /^(annuler|annule|stop|laisse tomber|non merci|c est bon|rien)$/;

function prochaineEtape(etat: Omit<EtatSuivi, "etape">): EtatSuivi["etape"] {
  if (!etat.numero) return "numero";
  if (!etat.email) return "email";
  return "cp";
}

/**
 * Gère le dialogue de suivi de commande.
 * Renvoie le texte à afficher, ou null si le message ne concerne pas le suivi
 * (la conversation continue alors normalement).
 */
export async function repondreSuivi(message: string, conversationId: string): Promise<ReponseSuivi> {
  const texte = await dialogue(message, conversationId);
  return typeof texte === "string" ? { texte } : texte;
}

async function dialogue(message: string, conversationId: string): Promise<string | { transmettre: true } | null> {
  if (!suiviConfigure()) return null;

  const enCours = await lireEtat(conversationId);
  // Pendant la saisie du numéro de colis ou l'envoi des fichiers, une phrase sur le remboursement
  // (« voici le numéro de suivi de mon colis… ») ne relance pas le dialogue.
  const etapeFinale = enCours?.etape === "pieces" || enCours?.etape === "colis";
  const motif: Motif | null = etapeFinale
    ? null
    : demandeRemboursement(message)
      ? "remboursement"
      : demandeProbleme(message);
  const nouvelleDemande = !!motif || (!etapeFinale && demandeSuivi(message));
  // Sans dialogue en cours (par exemple après « retrouvez ces informations dans votre e-mail »),
  // « je vais chercher », « je regarde dans mes mails »… : on lui dit qu'on l'attend.
  if (!enCours && !nouvelleDemande && vaChercherSeulement(message)) {
    return "D'accord, je vous attends ! Revenez vers moi dès que vous avez vos informations : je continuerai les recherches avec plaisir. Merci !";
  }
  if (!enCours && !nouvelleDemande) return null;

  if (enCours && ABANDON.test(normaliser(message))) {
    await ecrireEtat(conversationId, null);
    return "D'accord ! N'hésitez pas si vous avez une autre question.";
  }

  // « Je n'ai pas les informations », « je ne sais pas », « je ne retrouve pas mon numéro »…
  // pendant les questions sur la commande : on lui dit où les retrouver, puis on arrête.
  // « Ok je vais chercher », « je regarde dans mes mails », « un instant »… : on attend, sans « je n'ai pas compris ».
  if (enCours && ["numero", "email", "cp", "colis"].includes(enCours.etape) && vaChercher(message)) {
    const quoi = {
      numero: "votre **numéro de commande**",
      email: "votre **adresse e-mail**",
      cp: "votre **code postal**",
      colis: "le **numéro de suivi du colis**",
    }[enCours.etape as "numero" | "email" | "cp" | "colis"];
    return `D'accord, je vous attends ! Prenez votre temps : dès que vous avez ${quoi}, envoyez-le-moi et je continue les recherches. Merci !`;
  }
  if (enCours && ["numero", "email", "cp", "colis"].includes(enCours.etape) && sansLesInformations(message)) {
    await ecrireEtat(conversationId, null);
    return enCours.etape === "colis"
      ? "Désolée ! Vous pouvez retrouver le **numéro de suivi du colis** dans l'**e-mail d'expédition** de votre commande " +
          "(pensez à regarder dans vos spams). Revenez ensuite vers moi : je vous aiderai avec plaisir."
      : "Désolée ! Vous pouvez retrouver ces informations dans l'**e-mail de confirmation** de votre commande " +
          "(pensez à regarder dans vos spams). Revenez ensuite vers moi : je vous aiderai avec plaisir.";
  }

  // « Je vous communique le numéro de commande ? » en plein dialogue : oui, et on repose la question en cours.
  if (enCours && ["numero", "email", "cp", "colis"].includes(enCours.etape) && proposeInfos(message)) {
    return "Oui, bien sûr ! " + QUESTIONS[enCours.etape as "numero" | "email" | "cp" | "colis"];
  }

  // Produits cochés (ou décrits) : le message part tel quel à la conseillère.
  if (enCours?.etape === "produits") {
    await ecrireEtat(conversationId, null);
    return { transmettre: true };
  }

  // Remboursement : numéro de suivi du colis reçu, vérifié par le backend avant de continuer.
  if (enCours?.etape === "colis") return verifierColis(conversationId, enCours, message);

  // Remboursement : la cliente a validé ses fichiers → la demande part à la conseillère.
  if (enCours?.etape === "pieces") {
    const pieces = await listerPieces(conversationId);
    const photos = pieces.filter((p) => p.type === "photo").length;
    const preuves = pieces.filter((p) => p.type === "preuve").length;
    if (photos > 0 && preuves > 0) {
      await ecrireEtat(conversationId, null);
      return { transmettre: true };
    }
    const manque = [
      photos === 0 ? "au moins une **photo des produits**" : "",
      preuves === 0 ? "la **preuve d'envoi du retour**" : "",
    ].filter(Boolean);
    return (
      `Pour transmettre votre demande, il me manque ${manque.join(" et ")}. ` +
      "Ajoutez-les dans la carte ci-dessus, puis validez.\nPour arrêter, écrivez « annuler »."
    );
  }

  let etat: EtatSuivi;
  if (!enCours || (nouvelleDemande && !extraireNumero(message, true) && !extraireEmail(message))) {
    // Début du dialogue : on garde ce que la cliente a déjà donné (« ma commande 2344 », son e-mail…).
    const numero = extraireNumero(message, true) ?? undefined;
    const email = extraireEmail(message) ?? undefined;
    etat = { etape: "numero", numero, email, essais: enCours?.essais ?? 0, motif: motif ?? undefined };
    completer(etat, message);
    // Les 3 informations sont déjà dans la phrase : on lance directement la recherche.
    if (etat.numero && etat.email && etat.cp) return rechercher(conversationId, etat);
    etat.etape = prochaineEtape(etat);
    await ecrireEtat(conversationId, etat);
    if (motif === "remboursement") {
      return (
        "Je vais préparer votre **demande de remboursement**. J'ai d'abord besoin de **3 informations** : " +
        "votre numéro de commande, votre e-mail et votre code postal.\n\n" +
        QUESTIONS[etat.etape]
      );
    }
    if (motif) {
      return (
        "Je suis désolée pour ce désagrément. Pour retrouver les produits de votre commande, j'ai besoin de " +
        "**3 informations** : votre numéro de commande, votre e-mail et votre code postal.\n\n" +
        QUESTIONS[etat.etape]
      );
    }
    return (
      (proposeInfos(message) ? "Oui, bien sûr ! " : "") +
      "Je vais vérifier où en est votre commande. J'ai besoin de **3 informations** : " +
      "votre numéro de commande, votre e-mail et votre code postal.\n\n" +
      QUESTIONS[etat.etape]
    );
  }

  // Dialogue en cours : on récupère l'information attendue (et l'e-mail s'il est donné en passant).
  etat = { ...enCours };
  // Plusieurs informations d'un coup (« 93003 zapo@yahoo.fr 13013 ») : on les découpe.
  if (completer(etat, message)) {
    if (etat.numero && etat.email && etat.cp) return rechercher(conversationId, etat);
    etat.etape = prochaineEtape(etat);
    await ecrireEtat(conversationId, etat);
    return "Merci ! " + QUESTIONS[etat.etape];
  }
  const email = extraireEmail(message);
  if (email) etat.email = email;
  let compris = !!email;
  if (etat.etape === "numero") {
    const numero = extraireNumero(message, false);
    if (numero) {
      etat.numero = numero;
      compris = true;
    }
  } else if (etat.etape === "cp") {
    const cp = extraireCodePostal(message);
    if (cp) {
      compris = true;
      etat.etape = "cp";
      etat.cp = cp; // gardé pour la vérification du numéro de colis (remboursement)
      const resultat = await verifierCommande(etat.numero!, etat.email!, cp);
      return conclure(conversationId, etat, resultat);
    }
  }

  if (!compris) {
    // Adresse e-mail mal saisie (« zap@yahoo;fr », « zapo.yahoo.fr ») : on redemande une adresse valide.
    if (etat.etape === "email" && (message.includes("@") || !/\s/.test(message.trim()))) {
      return (
        "Cette adresse e-mail n'est pas valide. Merci de saisir une **adresse e-mail valide**, " +
        "par exemple **nom@exemple.fr**.\nPour arrêter, écrivez « annuler »."
      );
    }
    // Une autre question au milieu du dialogue : on abandonne le suivi et on y répond normalement.
    if (motsCles(message).length >= 2) {
      await ecrireEtat(conversationId, null);
      return null;
    }
    const exemple =
      etat.etape === "numero" ? " (des chiffres, par exemple 2344)" : etat.etape === "cp" ? " (par exemple 13013)" : "";
    return `Je n'ai pas reconnu cette information${exemple}. ${QUESTIONS[etat.etape]}\nPour arrêter, écrivez « annuler ».`;
  }

  if (etat.numero && etat.email && etat.cp) return rechercher(conversationId, etat);
  etat.etape = prochaineEtape(etat);
  await ecrireEtat(conversationId, etat);
  return "Merci ! " + QUESTIONS[etat.etape];
}

async function rechercher(conversationId: string, etat: EtatSuivi): Promise<string> {
  const resultat = await verifierCommande(etat.numero!, etat.email!, etat.cp!);
  return conclure(conversationId, { ...etat, etape: "cp" }, resultat);
}

async function conclure(conversationId: string, etat: EtatSuivi, resultat: ResultatSuivi): Promise<string> {
  if (resultat.etat === "introuvable") {
    const essais = etat.essais + 1;
    if (essais >= ESSAIS_MAX) {
      await ecrireEtat(conversationId, null);
      return (
        texteResultat(resultat) +
        "\n\nJe ne parviens pas à retrouver votre commande. Voulez-vous que je vous mette en relation avec une conseillère ?"
      );
    }
    // On recommence depuis le numéro de commande.
    await ecrireEtat(conversationId, { etape: "numero", essais, motif: etat.motif });
    return texteResultat(resultat) + "\n\nVérifions ensemble. " + QUESTIONS.numero + "\nPour arrêter, écrivez « annuler ».";
  }
  if (etat.motif && etat.numero && resultat.etat !== "erreur") return conclureProbleme(conversationId, etat, resultat);
  await ecrireEtat(conversationId, null);
  return texteResultat(resultat);
}

/** Produit manquant / endommagé : on affiche la liste des produits à cocher. */
async function conclureProbleme(conversationId: string, etat: EtatSuivi, resultat: ResultatSuivi): Promise<string> {
  const numero = etat.numero!;
  // Remboursement d'une commande expédiée : on vérifie d'abord le numéro de suivi du colis reçu.
  if (etat.motif === "remboursement" && resultat.etat === "trouvee" && avancement(resultat.etapes) !== "recue") {
    await ecrireEtat(conversationId, {
      etape: "colis",
      numero,
      email: etat.email,
      cp: etat.cp,
      essais: 0,
      motif: "remboursement",
    });
    return `J'ai bien retrouvé votre commande n° **${numero}**. ` + QUESTIONS.colis;
  }
  // Commande pas encore expédiée (aucun colis à vérifier) : on passe directement aux fichiers.
  if (etat.motif === "remboursement" && (resultat.etat === "trouvee" || resultat.etat === "en_preparation")) {
    return demanderPieces(conversationId, numero);
  }
  if (etat.motif !== "remboursement" && resultat.etat === "trouvee" && resultat.produits.length > 0) {
    await ecrireEtat(conversationId, { etape: "produits", numero, essais: 0, motif: etat.motif });
    return listeProduits(etat.motif!, numero, resultat.produits);
  }
  await ecrireEtat(conversationId, null);
  if (resultat.etat === "en_preparation" || (resultat.etat === "trouvee" && avancement(resultat.etapes) === "recue")) {
    return (
      carte(
        "recue",
        `Votre commande n° **${numero}** est **bien reçue** et **en cours de préparation** : elle n'a pas encore été expédiée.`,
      ) + "\n\nVoulez-vous tout de même parler à une conseillère ?"
    );
  }
  return (
    `Je n'ai pas pu afficher les produits de votre commande n° **${numero}**.` +
    "\n\nVoulez-vous que je vous mette en relation avec une conseillère ?"
  );
}

/** Remboursement : carte d'envoi des photos et de la preuve d'envoi du retour. */
async function demanderPieces(conversationId: string, numero: string, colis?: string): Promise<string> {
  await ecrireEtat(conversationId, { etape: "pieces", numero, colis, essais: 0, motif: "remboursement" });
  return (
    `[[remboursement:${numero}]]\n` +
    (colis
      ? `Merci, le numéro de colis **${colis}** est bien vérifié pour votre commande n° **${numero}**. `
      : `J'ai bien retrouvé votre commande n° **${numero}**. `) +
    "Pour votre demande de remboursement, envoyez-moi :\n" +
    "- des **photos des produits** que vous nous renvoyez ;\n" +
    "- la **preuve d'envoi du retour** (récépissé de dépôt ou bordereau La Poste).\n" +
    "Validez ensuite : je transmets votre demande à une conseillère."
  );
}

const PETITS_MOTS = new Set(
  "le la les de du un au en ma ta sa ce et ou il je tu on ne se me te ai as est nu no si oui".split(" "),
);

/**
 * Numéro de suivi d'un colis dans un message (« 6A12345678901 », « XY 1234 5678 9FR »…) :
 * la plus longue suite de morceaux contenant des chiffres (un suffixe court comme « FR » est accepté).
 */
export function extraireColis(message: string): string | null {
  const morceaux = message
    .split(/\s+/)
    .map((m) => m.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "").replace(/[-.]/g, ""));
  let meilleur = "";
  let courant = "";
  let prefixe = ""; // « XY » séparé des chiffres (« XY 1234 5678 9FR »)
  for (const m of morceaux) {
    const valable = /^[A-Za-z0-9]+$/.test(m) && (/\d/.test(m) || (courant !== "" && /^[A-Za-z]{1,3}$/.test(m) && !PETITS_MOTS.has(m.toLowerCase())));
    if (valable) {
      if (courant === "" && /\d/.test(m)) courant = prefixe;
      courant += m;
      if (courant.length > meilleur.length) meilleur = courant;
      prefixe = "";
    } else {
      courant = "";
      prefixe = /^[A-Za-z]{2}$/.test(m) && !PETITS_MOTS.has(m.toLowerCase()) ? m : "";
    }
  }
  const colis = meilleur.toUpperCase();
  return colis.length >= 8 && colis.length <= 40 && (colis.match(/\d/g)?.length ?? 0) >= 5 ? colis : null;
}

/** Étape « numéro de colis » du remboursement : le backend doit reconnaître le numéro avant de continuer. */
async function verifierColis(conversationId: string, etat: EtatSuivi, message: string): Promise<string | null> {
  const colis = extraireColis(message);
  if (!colis) {
    // Une autre question au milieu du dialogue : on abandonne et on y répond normalement.
    if (motsCles(message).length >= 3) {
      await ecrireEtat(conversationId, null);
      return null;
    }
    return (
      "Je n'ai pas reconnu de numéro de colis (par exemple **6A12345678901**). " +
      QUESTIONS.colis +
      "\nPour arrêter, écrivez « annuler »."
    );
  }

  const resultat = await verifierCommande(etat.numero!, etat.email!, etat.cp!, colis);
  if (resultat.etat === "erreur") {
    await ecrireEtat(conversationId, null);
    return (
      "Désolée, je ne parviens pas à vérifier le numéro de colis pour le moment." +
      "\n\nVoulez-vous que je vous mette en relation avec une conseillère ?"
    );
  }
  // Le backend renvoie un numéro de suivi : le colis est reconnu, on passe à la dernière étape.
  if (resultat.etat === "trouvee" && resultat.colis) {
    return demanderPieces(conversationId, etat.numero!, resultat.colis);
  }

  const essais = etat.essais + 1;
  if (essais >= ESSAIS_MAX) {
    await ecrireEtat(conversationId, null);
    return (
      `Ce numéro de colis **${colis}** n'est pas vérifiable.` +
      "\n\nJe ne parviens pas à vérifier votre colis. Voulez-vous que je vous mette en relation avec une conseillère ?"
    );
  }
  await ecrireEtat(conversationId, { ...etat, essais });
  return (
    `Ce numéro de colis **${colis}** n'est pas vérifiable. ` +
    "Vérifiez-le dans l'e-mail d'expédition de votre commande et renvoyez-le-moi." +
    "\nPour arrêter, écrivez « annuler »."
  );
}

/** Vrai si la conversation attend les fichiers du remboursement (pour autoriser l'envoi). */
export async function attendPieces(conversationId: string): Promise<string | null> {
  const etat = await lireEtat(conversationId);
  return etat?.etape === "pieces" ? (etat.numero ?? "") : null;
}
