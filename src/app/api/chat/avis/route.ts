import { noterAvis } from "@/lib/avis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** POST { conversationId, avisId, note } : la cliente note la conseillère (1 à 5 étoiles). */
export async function POST(req: Request) {
  let corps: { conversationId?: unknown; avisId?: unknown; note?: unknown };
  try {
    corps = await req.json();
  } catch {
    return Response.json({ erreur: "Requête invalide." }, { status: 400 });
  }
  const conversationId = typeof corps.conversationId === "string" ? corps.conversationId : "";
  const avisId = Number(corps.avisId);
  const note = Number(corps.note);
  if (!UUID.test(conversationId) || !Number.isInteger(avisId) || avisId <= 0) {
    return Response.json({ erreur: "Avis inconnu." }, { status: 404 });
  }
  if (!Number.isInteger(note) || note < 1 || note > 5) {
    return Response.json({ erreur: "La note doit être comprise entre 1 et 5." }, { status: 400 });
  }
  if (!(await noterAvis(conversationId, avisId, note))) {
    return Response.json({ erreur: "Avis inconnu." }, { status: 404 });
  }
  return Response.json({ ok: true, note });
}
