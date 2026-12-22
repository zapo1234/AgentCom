import crypto from "node:crypto";
import { pool } from "./db";
import { normaliser } from "./recherche";

/** Qui a la main sur une conversation. */
export type Statut = "assistant" | "attente" | "conseillere" | "close";

/** Préfixes des messages affichés différemment dans le chat. */
export const PREFIXE_CONSEILLERE = "👩 ";
export const PREFIXE_NOTICE = "🔔 ";
export const TEXTE_BOUTON = "Parler à une conseillère";

// ---------------------------------------------------------------------------
// État des conversations
// ---------------------------------------------------------------------------

export async function lireStatut(id: string): Promise<{ statut: Statut; conseillere: string | null }> {
  const { rows } = await pool.query<{ statut: Statut; conseillere: string | null }>(
    "SELECT statut, conseillere FROM conversations WHERE id = $1",
    [id],
  );
  return rows[0] ?? { statut: "assistant", conseillere: null };
}

export async function changerStatut(id: string, statut: Statut, conseillere?: string | null): Promise<void> {
  await pool.query(
    `UPDATE conversations
       SET statut = $2,
           conseillere = COALESCE($3, conseillere),
           demande_le = CASE WHEN $2 = 'attente' THEN now() ELSE demande_le END,
           echecs = CASE WHEN $2 = 'assistant' THEN 0 ELSE echecs END,
           maj_le = now()
     WHERE id = $1`,
    [id, statut, conseillere ?? null],
  );
}

/** Compte les réponses ratées d'affilée (remis à zéro dès qu'une réponse est trouvée). */
export async function noterReponse(id: string, echec: boolean): Promise<number> {
  const { rows } = await pool.query<{ echecs: number }>(
    "UPDATE conversations SET echecs = CASE WHEN $2 THEN echecs + 1 ELSE 0 END WHERE id = $1 RETURNING echecs",
    [id, echec],
  );
  return rows[0]?.echecs ?? 0;
}

// ---------------------------------------------------------------------------
// Demande de la cliente et horaires
// ---------------------------------------------------------------------------

const DEMANDE =
  /\b((parler|discuter|echanger|contacter|joindre|avoir|veux|voudrais|besoin)\b.*\b(conseillere?|conseiller|humain|quelqu un|vraie personne|une personne|personne reelle|agent|service client)|^(une )?(conseillere?|conseiller|humain|un humain)$)/;

/** « Je veux parler à quelqu'un », « Parler à une conseillère », « un humain »… */
export function demandeConseillere(message: string): boolean {
  return DEMANDE.test(normaliser(message));
}

// « Je ne trouve pas de solution à ma demande », « ça ne m'aide pas », « toujours pas de réponse »…
// (Pas « ça ne marche pas » : c'est souvent une vraie question sur un produit.)
const INSATISFACTION =
  /\b(je (ne )?(trouve|trouvais) (pas|aucune?|rien)|pas (trouve|eu) (de |la |ma |une )?(solution|reponse)|(pas|aucune|toujours pas|toujours aucune) (de )?(solution|reponse) a (ma|mon|mes) (demande|question|probleme|souci)|(ca|cela|vous|tu|votre reponse|ta reponse|vos reponses) (ne )?(m )?(aide|aidez|aident) pas|(ca|cela) (ne )?(m )?(aide|sert) (a )?rien|(ca|cela) (ne )?(resout|regle) (pas|rien)|toujours pas (de )?(solution|reponse)|je (ne )?comprends (pas|rien) (a )?(votre|ta|la|vos|tes) reponse|vous (ne )?(me )?(comprenez|repondez) pas|tu (ne )?(me )?(comprends|reponds) pas|je (suis|reste) bloquee?|personne (ne )?(me )?repond)\b/;

// « Je n'ai pas la réponse que je souhaite », « pas la bonne réponse », « ce n'est pas ce que je cherche »,
// « vous n'avez pas compris ma question », « rien ne correspond »…
const PAS_LA_BONNE_REPONSE =
  /\b(pas|plus|jamais) (encore |toujours )?(eu |obtenu |trouve |vu |)(la |ma |une |de |d |votre |vos |)(bonne |vraie |)(reponse|reponses)\b(?! (a|de|par) (mon|ma|mes|votre|vos) (mail|email|e mail|message|courrier|appel))|\bmauvaise(s)? reponse(s)?\b|\breponse(s)? (que |qu )(je|j)\b|\b(reponse|reponses|ca|cela|ceci|rien) (ne |n )?(me )?(convient|conviennent|correspond|correspondent|repond|repondent|colle) (pas|a rien|plus)\b|\brien ne (correspond|convient|colle)\b|\b(ca|cela|vous|tu) (ne |n )?(repond|repondez|reponds) (pas|jamais) a (ma|mes|la) (question|questions|demande)\b|\b(c|ce|cela) (n )?(est|etait) pas (du tout |vraiment )?(ca|ma question|ma demande|ce que)\b|\bpas (du tout )?ce que je\b|\b(vous|tu) (n |ne )?(avez|as) (pas|rien) compris\b|\bje cherche autre chose\b|\b(pas|jamais) trouvee? mon bonheur\b|\btrouve (pas|plus) mon bonheur\b|\b(arrive|parviens) (pas|plus) a (avoir|obtenir|trouver) (une |la |de |ma |une )?(reponse|solution|information|ce que)\b/;
// « Je n'arrive pas à trouver ce que je veux », « je trouve pas ce que je cherche »…
const CE_QUE_JE_VEUX =
  /\bce (que|qu) (je |j )?(veux|voulais|voudrais|cherche|cherchais|demande|demandais|souhaite|souhaitais|attends|attend|attendais|desire|voulait|veut)\b/;

/** La cliente dit que l'assistante ne l'aide pas : on lui propose une conseillère. */
export function insatisfaite(message: string): boolean {
  const n = normaliser(message);
  if (PAS_LA_BONNE_REPONSE.test(n)) return true;
  if (CE_QUE_JE_VEUX.test(n) && /\b(pas|plus|rien|jamais|aucun|aucune|n arrive|narrive)\b/.test(n)) return true;
  // « Je ne trouve pas mon colis / la couleur » sont de vraies questions : on exige « solution » ou « réponse ».
  if (/\bje (ne )?(trouve|trouvais) (pas|aucune?|rien)\b/.test(n) && !/\b(solution|reponse|aide)\b/.test(n)) {
    return INSATISFACTION.test(n.replace(/\bje (ne )?(trouve|trouvais) (pas|aucune?|rien)\b/, ""));
  }
  return INSATISFACTION.test(n);
}

export const MESSAGE_PROPOSITION_CONSEILLERE =
  "Je suis désolée de ne pas avoir pu vous aider. Souhaitez-vous parler à une conseillère directement ?\n▸ " + TEXTE_BOUTON;

// « Je n'arrive pas à payer / me connecter / créer mon compte », « impossible de valider mon panier »…
const BLOCAGE_ACTION =
  /\b((je )?(n )?(arrive|arrivons|parviens) (pas|plus)|(je )?(ne )?(peux|peut|pourrai|reussis) (pas|plus)|impossible|pas moyen|pas possible|ca (ne )?(me )?(laisse|permet) pas|(il|ca|le site|on) (ne )?(me )?(laisse|permet) pas) (de |d )?(a |au |aux )?(me |m |se |s |vous |y )?(payer|paye|connecter|connecte|reconnecter|logger|loguer|acceder|acces|inscrire|inscription|enregistrer|commander|acheter|passer (une |ma |la |mon |)?(commande|paiement)|(creer|ouvrir) (un |mon |une |ma |le |la |l |)?(compte|session|espace|identifiant|site|appli|application|page)|(valider|regler|finaliser|finir|terminer|faire|effectuer) (un |mon |une |ma |le |la |l |)?(panier|paiement|achat|commande|carte|compte|inscription|code)|(ajouter|mettre)( \S+){0,4} (au|dans le|dans mon|a mon) panier|utiliser (le site|l appli|l application|mon compte|ma carte)|changer (mon |le )?mot de passe|modifier (mon |le )?mot de passe|reinitialiser|recuperer (mon|le) (compte|mot de passe|acces)|aller sur (le site|mon compte|l appli))\b/;
// « J'ai un problème avec mon compte », « bug sur le site », « mon paiement est bloqué »…
const SUJET_SITE =
  "(site|site internet|site web|compte|espace client|espace fidelite|mon espace|connexion|identifiant|identifiants|mot de passe|mdp|paiement|paiements|carte bancaire|carte bleue|cb|panier|application|appli|page|lien|inscription|abonnement|plateforme|service)";
const PROBLEME_SUJET = new RegExp(
  `\\b(probleme|problemes|souci|soucis|bug|bugs|beug|beugs|erreur|erreurs|bloque|bloquee|blocage|panne|dysfonctionnement)\\b(\\s+\\S+){0,4}?\\s+${SUJET_SITE}\\b|\\b${SUJET_SITE}\\b(\\s+\\S+){0,3}?\\s+(ne |n )?(marche|fonctionne|charge|s affiche|repond|passe|s ouvre|veut) (pas|plus|rien)\\b|\\b${SUJET_SITE}\\b(\\s+\\S+){0,3}?\\s+(bug|bugue|beug|beugue|plante|bloque|bloquee|refuse|refusee|inaccessible|en panne|hs)\\b`,
);
// Ce qui relève du suivi de commande / du remboursement : géré par son propre parcours.
const SUJET_COMMANDE =
  /\b(rembours\w*|colis|livraison|livre|livree|expedi\w*|suivi|tracking|retour|retourner|renvoyer|facture|manque|manquant|abime|casse|endommage|recu|recue)\b|\bcommande\b/;

/** Problème sur le site, le compte, la connexion ou le paiement (sans parler d'une commande passée). */
export function problemeSite(message: string): boolean {
  const n = normaliser(message);
  // « passer / valider / finaliser commande » = un achat en cours, pas une commande existante.
  const sansAchat = n.replace(/\b(passer|valider|finaliser|terminer|faire|effectuer) (une |ma |la |mon |)?commande\b/g, "achat");
  if (SUJET_COMMANDE.test(sansAchat)) return false;
  return BLOCAGE_ACTION.test(n) || PROBLEME_SUJET.test(n);
}

export const MESSAGE_PROBLEME_SITE =
  "Je suis désolée pour ce souci. Pour le régler au plus vite, voulez-vous parler à une conseillère ?\n▸ " + TEXTE_BOUTON;

const ACCEPTE =
  /^(oui|ouais|ouai|oue|yes|ok|okay|d accord|daccord|volontiers|je veux bien|avec plaisir|go|carrement|bien sur|svp|s il vous plait|s il te plait)\b/;

/** La cliente répond « oui » à « voulez-vous parler à une conseillère ? ». */
export function accepteConseillere(message: string, derniereReponse: string | undefined): boolean {
  // « …parler à une conseillère ? », « …une conseillère directement ? », « …une conseillère en temps réel ? »
  if (!derniereReponse || !/une conseillère[^?\n]{0,30} \?/i.test(derniereReponse)) {
    return false;
  }
  return ACCEPTE.test(normaliser(message));
}

/** Du lundi au vendredi, de 9h00 à 17h30 (heure de Paris). */
export function horairesOuverts(date = new Date()): boolean {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Paris",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const val = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  if (["Sat", "Sun"].includes(val("weekday"))) return false;
  const minutes = Number(val("hour")) * 60 + Number(val("minute"));
  return minutes >= 9 * 60 && minutes < 17 * 60 + 30;
}

export const MESSAGE_ATTENTE =
  `${PREFIXE_NOTICE}Je vous mets en relation avec une conseillère, merci de patienter quelques instants… ` +
  "Vous pouvez déjà lui décrire votre demande ici.";

export const MESSAGE_HORS_HORAIRES =
  `${PREFIXE_NOTICE}Nos conseillères sont disponibles du lundi au vendredi, de 9h00 à 17h30. ` +
  "Laissez-nous ici votre **e-mail ou votre numéro de téléphone**, votre **numéro de commande** si vous en avez un, " +
  "et votre demande : nous vous recontacterons dès la réouverture.";

/** Samedi ou dimanche (heure de Paris). */
export function estWeekEnd(date = new Date()): boolean {
  const jour = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", weekday: "short" }).format(date);
  return jour === "Sat" || jour === "Sun";
}

export const MESSAGE_WEEK_END =
  `${PREFIXE_NOTICE}Nos conseillères sont disponibles du **lundi au vendredi, de 9h00 à 17h30**. ` +
  "Laissez-nous ici votre **e-mail ou votre numéro de téléphone**, votre **numéro de commande** si vous en avez un, " +
  "et votre demande : une conseillère vous recontactera **lundi prochain** pour traiter votre requête.";

/** Message quand la cliente demande une conseillère en dehors des horaires (le week-end : rappel le lundi). */
export function messageHorsHoraires(date = new Date()): string {
  return estWeekEnd(date) ? MESSAGE_WEEK_END : MESSAGE_HORS_HORAIRES;
}

// ---------------------------------------------------------------------------
// Connexion du poste conseillère (un seul mot de passe, dans .env)
// ---------------------------------------------------------------------------

const NOM_COOKIE = "elyamaje_conseillere";
const DUREE_SESSION = 12 * 60 * 60; // 12 heures

function motDePasse(): string | null {
  const mdp = process.env.CONSEILLERE_MOT_DE_PASSE ?? "";
  return mdp.length >= 8 ? mdp : null;
}

export function posteConfigure(): boolean {
  return motDePasse() !== null;
}

/** Jeton de session dérivé du mot de passe : changer le mot de passe déconnecte tout le monde. */
function jeton(): string | null {
  const mdp = motDePasse();
  return mdp ? crypto.createHmac("sha256", mdp).update("poste-conseillere-v1").digest("hex") : null;
}

function egal(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function motDePasseValide(saisi: string): boolean {
  const mdp = motDePasse();
  return mdp !== null && egal(saisi, mdp);
}

export function cookieConnexion(): string {
  return `${NOM_COOKIE}=${jeton()}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${DUREE_SESSION}`;
}

export function cookieDeconnexion(): string {
  return `${NOM_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}

export function estConnectee(req: Request): boolean {
  const attendu = jeton();
  if (!attendu) return false;
  const cookie = (req.headers.get("cookie") ?? "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(NOM_COOKIE + "="));
  return !!cookie && egal(cookie.slice(NOM_COOKIE.length + 1), attendu);
}
