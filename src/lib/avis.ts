import { pool } from "./db";

/**
 * Notes (1 à 5 étoiles) données par les clientes à la fin d'un échange avec une conseillère.
 * Le message de fin (« … a clôturé la conversation ») porte le repère [[avis:ID]] :
 * le chat affiche alors les étoiles sous ce message.
 */

export const REPERE_AVIS = /\[\[avis:(\d+)\]\]/;

/** Crée l'avis (encore sans note) et renvoie le repère à placer dans le message de fin. */
export async function creerAvis(conversationId: string, conseillere: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO avis_conseillere (conversation_id, conseillere) VALUES ($1, $2) RETURNING id",
    [conversationId, conseillere],
  );
  return `[[avis:${rows[0].id}]]`;
}

/** Enregistre (ou change) la note de la cliente. Faux si l'avis n'appartient pas à la conversation. */
export async function noterAvis(conversationId: string, id: number, note: number): Promise<boolean> {
  const { rowCount } = await pool.query(
    "UPDATE avis_conseillere SET note = $3, note_le = now() WHERE id = $2 AND conversation_id = $1",
    [conversationId, id, note],
  );
  return (rowCount ?? 0) > 0;
}

/** Notes déjà données dans une conversation : { idAvis: note }. */
export async function notesConversation(conversationId: string): Promise<Record<string, number>> {
  const { rows } = await pool.query<{ id: string; note: number }>(
    "SELECT id, note FROM avis_conseillere WHERE conversation_id = $1 AND note IS NOT NULL",
    [conversationId],
  );
  return Object.fromEntries(rows.map((r) => [r.id, r.note]));
}
