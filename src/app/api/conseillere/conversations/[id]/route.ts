import {
  PREFIXE_CONSEILLERE,
  PREFIXE_NOTICE,
  changerStatut,
  estConnectee,
  lireStatut,
} from "@/lib/conseillere";
import { chargerHistorique, enregistrerMessages, versAffichage } from "@/lib/conversations";
import { pool } from "@/lib/db";
import { listerPieces } from "@/lib/piecesJointes";
import { creerAvis, notesConversation } from "@/lib/avis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Contexte = { params: Promise<{ id: string }> };

async function ajouter(id: string, texte: string) {
  await enregistrerMessages(id, [{ role: "assistant", content: [{ type: "text", text: texte }] }]);
}

/** GET : historique complet d'une conversation (la marque comme lue). */
export async function GET(req: Request, { params }: Contexte) {
  if (!estConnectee(req)) return Response.json({ erreur: "Non connectée." }, { status: 401 });
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ erreur: "Conversation inconnue." }, { status: 404 });

  const historique = await chargerHistorique(id);
  const etat = await lireStatut(id);
  await pool.query("UPDATE conversations SET vu_le = now() WHERE id = $1", [id]);
  const pieces = await listerPieces(id);
  const notes = await notesConversation(id);
  return Response.json({ messages: versAffichage(historique), ...etat, pieces, notes });
}

/**
 * POST { action, prenom, texte } :
 *   prendre : la conseillère prend la conversation en charge
 *   message : elle écrit à la cliente
 *   rendre  : elle rend la main à l'assistante
 *   clore   : elle clôture l'échange
 */
export async function POST(req: Request, { params }: Contexte) {
  if (!estConnectee(req)) return Response.json({ erreur: "Non connectée." }, { status: 401 });
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ erreur: "Conversation inconnue." }, { status: 404 });

  const corps = await req.json().catch(() => ({}));
  const action = String(corps.action ?? "");
  const prenom = String(corps.prenom ?? "").trim().slice(0, 30);
  const texte = String(corps.texte ?? "").trim().slice(0, 2000);
  if (!prenom) return Response.json({ erreur: "Indiquez votre prénom." }, { status: 400 });

  const etat = await lireStatut(id);
  const arrivee = `${PREFIXE_NOTICE}**${prenom}**, conseillère Elyamaje, a rejoint la conversation.`;

  switch (action) {
    case "prendre":
      if (etat.statut !== "conseillere" || etat.conseillere !== prenom) {
        await changerStatut(id, "conseillere", prenom);
        await ajouter(id, arrivee);
      }
      break;
    case "message":
      if (!texte) return Response.json({ erreur: "Message vide." }, { status: 400 });
      // Écrire sans avoir cliqué « Prendre en charge » vaut prise en charge.
      if (etat.statut !== "conseillere" || etat.conseillere !== prenom) {
        await changerStatut(id, "conseillere", prenom);
        await ajouter(id, arrivee);
      }
      await ajouter(id, `${PREFIXE_CONSEILLERE}**${prenom}** :\n${texte}`);
      break;
    case "rendre":
      await changerStatut(id, "assistant");
      await ajouter(
        id,
        `${PREFIXE_NOTICE}${await creerAvis(id, etat.conseillere ?? prenom)}${prenom} vous a remise entre les mains de l'assistante Elyamaje. Posez-moi vos questions, ou demandez à nouveau une conseillère si besoin.`,
      );
      break;
    case "clore":
      await changerStatut(id, "close");
      await ajouter(
        id,
        `${PREFIXE_NOTICE}${await creerAvis(id, etat.conseillere ?? prenom)}${prenom} a clôturé la conversation. Merci et à bientôt chez Elyamaje !`,
      );
      break;
    default:
      return Response.json({ erreur: "Action inconnue." }, { status: 400 });
  }
  return Response.json({ ok: true });
}
