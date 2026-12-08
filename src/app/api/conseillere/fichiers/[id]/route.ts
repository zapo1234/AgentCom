import { estConnectee } from "@/lib/conseillere";
import { lirePiece, servirPiece } from "@/lib/piecesJointes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Contexte = { params: Promise<{ id: string }> };

/** GET : ouvre (ou télécharge avec ?telecharger=1) un fichier envoyé par une cliente. Réservé aux conseillères. */
export async function GET(req: Request, { params }: Contexte) {
  if (!estConnectee(req)) return new Response("Non connectée.", { status: 401 });
  const id = Number((await params).id);
  if (!Number.isInteger(id)) return new Response("Fichier inconnu.", { status: 404 });
  const piece = await lirePiece(id);
  if (!piece) return new Response("Fichier inconnu ou supprimé (conservation : 3 mois).", { status: 404 });
  return servirPiece(piece, new URL(req.url).searchParams.has("telecharger"));
}
