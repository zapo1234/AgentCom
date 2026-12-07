import { pool } from "./db";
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
  | { etat: "trouvee"; numero: string; etapes: Etape[]; transporteur: string | null }
  | { etat: "en_preparation"; numero: string }
  | { etat: "introuvable"; message: string }
  | { etat: "erreur" };

const DELAI_MS = 10_000;

/** Interroge le backend pour une commande. Ne lève jamais d'exception. */
export async function verifierCommande(numero: string, email: string, codePostal: string): Promise<ResultatSuivi> {
  const config = configuration();
  if (!config) return { etat: "erreur" };

  const url = `${config.url}/api/verifyOrder/${encodeURIComponent(numero)}/${encodeURIComponent(email)}/${encodeURIComponent(codePostal)}`;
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
    };

    if (corps.success && Array.isArray(corps.status)) {
      const transporteur = typeof corps.order?.shipping_method === "string" ? corps.order.shipping_method : null;
      return { etat: "trouvee", numero, etapes: corps.status, transporteur };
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

interface EtatSuivi {
  etape: "numero" | "email" | "cp";
  numero?: string;
  email?: string;
  essais: number;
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
// … sauf si la cliente parle d'autre chose (la FAQ y répond) : annuler, facture, retour, produit manquant…
const AUTRE_SUJET =
  /\b(annul\w*|modifi\w*|changer|factur\w*|retour\w*|retourner|rembours\w*|echang\w*|manque\w*|manquant\w*|abime\w*|casse\w*|endommage\w*|erreur|mauvais\w*|code promo|promo|reduction|points|fidelite|comment (passer|faire une) commande|frais|tarif\w*|prix|cout\w*)\b/;

export function demandeSuivi(message: string): boolean {
  const n = normaliser(message);
  if (DEMANDE_SUIVI.test(n)) return true;
  if (AUTRE_SUJET.test(n)) return false;
  // « Je n'ai toujours rien reçu », « j'ai rien reçu »
  if (/\b(rien|toujours pas|jamais) (recu|eu|arrive)\b/.test(n)) return true;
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
export async function repondreSuivi(message: string, conversationId: string): Promise<string | null> {
  if (!suiviConfigure()) return null;

  const enCours = await lireEtat(conversationId);
  const nouvelleDemande = demandeSuivi(message);
  if (!enCours && !nouvelleDemande) return null;

  if (enCours && ABANDON.test(normaliser(message))) {
    await ecrireEtat(conversationId, null);
    return "D'accord ! N'hésitez pas si vous avez une autre question.";
  }

  let etat: EtatSuivi;
  if (!enCours || (nouvelleDemande && !extraireNumero(message, true) && !extraireEmail(message))) {
    // Début du dialogue : on garde ce que la cliente a déjà donné (« ma commande 2344 », son e-mail…).
    const numero = extraireNumero(message, true) ?? undefined;
    const email = extraireEmail(message) ?? undefined;
    etat = { etape: "numero", numero, email, essais: enCours?.essais ?? 0 };
    etat.etape = prochaineEtape(etat);
    await ecrireEtat(conversationId, etat);
    return (
      "Je vais vérifier où en est votre commande. J'ai besoin de **3 informations** : " +
      "votre numéro de commande, votre e-mail et votre code postal.\n\n" +
      QUESTIONS[etat.etape]
    );
  }

  // Dialogue en cours : on récupère l'information attendue (et l'e-mail s'il est donné en passant).
  etat = { ...enCours };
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

  etat.etape = prochaineEtape(etat);
  await ecrireEtat(conversationId, etat);
  return "Merci ! " + QUESTIONS[etat.etape];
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
    await ecrireEtat(conversationId, { etape: "numero", essais });
    return texteResultat(resultat) + "\n\nVérifions ensemble. " + QUESTIONS.numero + "\nPour arrêter, écrivez « annuler ».";
  }
  await ecrireEtat(conversationId, null);
  return texteResultat(resultat);
}
