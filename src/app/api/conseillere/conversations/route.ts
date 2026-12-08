import { estConnectee } from "@/lib/conseillere";
import { pool } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function apercu(contenu: unknown): string {
  if (typeof contenu === "string") return contenu.slice(0, 80);
  if (Array.isArray(contenu)) {
    const t = contenu.find((b) => b && b.type === "text");
    return typeof t?.text === "string" ? t.text.slice(0, 80) : "";
  }
  return "";
}

/** GET : conversations en attente, en cours, et clôturées dans les 14 derniers jours. */
export async function GET(req: Request) {
  if (!estConnectee(req)) return Response.json({ erreur: "Non connectée." }, { status: 401 });

  const { rows } = await pool.query(`
    SELECT c.id, c.statut, c.conseillere, c.demande_le,
      (SELECT contenu FROM messages m WHERE m.conversation_id = c.id AND m.role = 'user' ORDER BY m.id DESC LIMIT 1) AS dernier_client,
      (SELECT max(m.cree_le) FROM messages m WHERE m.conversation_id = c.id) AS dernier_message,
      (SELECT count(*)::int FROM messages m
        WHERE m.conversation_id = c.id AND m.role = 'user'
          AND m.cree_le > COALESCE(c.vu_le, c.demande_le, 'epoch')) AS non_lus
    FROM conversations c
    WHERE c.statut IN ('attente', 'conseillere')
       OR (c.statut = 'close' AND c.maj_le > now() - interval '14 days')
    ORDER BY CASE c.statut WHEN 'attente' THEN 0 WHEN 'conseillere' THEN 1 ELSE 2 END, c.demande_le
    LIMIT 100`);

  return Response.json({
    conversations: rows.map((r) => ({
      id: r.id,
      statut: r.statut,
      conseillere: r.conseillere,
      demandeLe: r.demande_le,
      dernierMessage: r.dernier_message,
      apercu: apercu(r.dernier_client),
      nonLus: r.non_lus,
    })),
  });
}
