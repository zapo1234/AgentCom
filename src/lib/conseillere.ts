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
