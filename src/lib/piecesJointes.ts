import { pool } from "./db";

// ---------------------------------------------------------------------------
// Fichiers envoyés par la cliente pour une demande de remboursement
// (photos des produits + preuve d'envoi du retour). Stockés dans PostgreSQL.
// ---------------------------------------------------------------------------

export type TypePiece = "photo" | "preuve";

export const TAILLE_MAX = 10 * 1024 * 1024; // 10 Mo par fichier
export const NOMBRE_MAX = 5; // par conversation

export interface Piece {
  id: number;
  type: TypePiece;
  nom: string;
  mime: string;
  taille: number;
}

/**
 * Type réel du fichier, lu dans ses premiers octets (on ne fait pas confiance
 * à l'extension ni au type annoncé par le navigateur).
 */
export function typeReel(octets: Uint8Array): string | null {
  const debut = (n: number) => Array.from(octets.subarray(0, n));
  const ascii = (de: number, a: number) => String.fromCharCode(...octets.subarray(de, a));
  if (octets.length < 12) return null;
  if (debut(3).join() === "255,216,255") return "image/jpeg";
  if (debut(8).join() === "137,80,78,71,13,10,26,10") return "image/png";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(0, 5) === "%PDF-") return "application/pdf";
  // HEIC / HEIF (photos d'iPhone) : boîte « ftyp » suivie d'une marque heic, heix, mif1…
  if (ascii(4, 8) === "ftyp" && /^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(ascii(8, 12))) return "image/heic";
  return null;
}

/** Nom de fichier affichable : sans chemin ni caractères spéciaux. */
export function nomPropre(nom: string): string {
  const base = nom.split(/[\\/]/).pop() ?? "fichier";
  return base.replace(/[^\p{L}\p{N} ._()-]/gu, "_").slice(0, 120) || "fichier";
}

export async function listerPieces(conversationId: string): Promise<Piece[]> {
  const { rows } = await pool.query<Piece>(
    "SELECT id::int AS id, type, nom, mime, taille FROM pieces_jointes WHERE conversation_id = $1 ORDER BY id",
    [conversationId],
  );
  return rows;
}

export async function ajouterPiece(
  conversationId: string,
  type: TypePiece,
  nom: string,
  mime: string,
  contenu: Uint8Array,
): Promise<Piece> {
  // Ménage : fichiers de plus de 3 mois.
  await pool.query("DELETE FROM pieces_jointes WHERE cree_le < now() - interval '3 months'");
  const { rows } = await pool.query<Piece>(
    `INSERT INTO pieces_jointes (conversation_id, type, nom, mime, taille, contenu)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id::int AS id, type, nom, mime, taille`,
    [conversationId, type, nom, mime, contenu.length, Buffer.from(contenu)],
  );
  return rows[0];
}

export async function supprimerPiece(conversationId: string, id: number): Promise<void> {
  await pool.query("DELETE FROM pieces_jointes WHERE id = $1 AND conversation_id = $2", [id, conversationId]);
}

export async function lirePiece(id: number): Promise<(Piece & { contenu: Buffer; conversation_id: string }) | null> {
  const { rows } = await pool.query(
    "SELECT id::int AS id, conversation_id, type, nom, mime, taille, contenu FROM pieces_jointes WHERE id = $1",
    [id],
  );
  return rows[0] ?? null;
}

/** Réponse HTTP qui sert un fichier sans risque (jamais interprété comme une page). */
export function servirPiece(piece: { nom: string; mime: string; contenu: Buffer }, telecharger: boolean): Response {
  const entetes: Record<string, string> = {
    "Content-Type": piece.mime,
    "Content-Disposition": `${telecharger ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(piece.nom)}`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  };
  // Les images sont isolées ; le PDF garde la visionneuse du navigateur.
  if (piece.mime !== "application/pdf") {
    entetes["Content-Security-Policy"] = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox";
  }
  return new Response(new Uint8Array(piece.contenu), { headers: entetes });
}
