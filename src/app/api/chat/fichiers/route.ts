import {
  NOMBRE_MAX,
  TAILLE_MAX,
  ajouterPiece,
  listerPieces,
  nomPropre,
  supprimerPiece,
  typeReel,
  type TypePiece,
} from "@/lib/piecesJointes";
import { attendPieces } from "@/lib/suiviCommande";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const erreur = (texte: string, status = 400) => Response.json({ erreur: texte }, { status });

/** GET ?conversationId=… : fichiers déjà envoyés (sans leur contenu). */
export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("conversationId") ?? "";
  if (!UUID.test(id)) return Response.json({ pieces: [] });
  return Response.json({ pieces: await listerPieces(id) });
}

/** POST (multipart) conversationId, type (photo | preuve), fichier. */
export async function POST(req: Request) {
  // Refus rapide des envois trop gros, avant de lire le corps.
  const longueur = Number(req.headers.get("content-length") ?? 0);
  if (longueur > TAILLE_MAX + 64 * 1024) return erreur("Fichier trop lourd (10 Mo maximum).", 413);

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return erreur("Envoi invalide.");
  }
  const conversationId = String(form.get("conversationId") ?? "");
  const type = String(form.get("type") ?? "") as TypePiece;
  const fichier = form.get("fichier");
  if (!UUID.test(conversationId)) return erreur("Conversation inconnue.");
  if (type !== "photo" && type !== "preuve") return erreur("Type de fichier inconnu.");
  if (!(fichier instanceof File)) return erreur("Aucun fichier reçu.");

  // Les fichiers ne sont acceptés que pendant une demande de remboursement.
  if ((await attendPieces(conversationId)) === null) {
    return erreur("Aucune demande de remboursement en cours dans cette conversation.", 409);
  }
  if (fichier.size === 0) return erreur("Le fichier est vide.");
  if (fichier.size > TAILLE_MAX) return erreur("Fichier trop lourd (10 Mo maximum).", 413);
  if ((await listerPieces(conversationId)).length >= NOMBRE_MAX) {
    return erreur(`${NOMBRE_MAX} fichiers maximum : retirez-en un pour en ajouter un autre.`);
  }

  const octets = new Uint8Array(await fichier.arrayBuffer());
  const mime = typeReel(octets);
  if (!mime) return erreur("Format non accepté : envoyez une photo (JPG, PNG, WEBP, HEIC) ou un PDF.");

  const piece = await ajouterPiece(conversationId, type, nomPropre(fichier.name), mime, octets);
  return Response.json({ piece });
}

/** DELETE ?conversationId=…&id=… : retire un fichier (avant validation). */
export async function DELETE(req: Request) {
  const params = new URL(req.url).searchParams;
  const conversationId = params.get("conversationId") ?? "";
  const id = Number(params.get("id"));
  if (!UUID.test(conversationId) || !Number.isInteger(id)) return erreur("Requête invalide.");
  if ((await attendPieces(conversationId)) === null) return erreur("La demande a déjà été transmise.", 409);
  await supprimerPiece(conversationId, id);
  return Response.json({ ok: true });
}
