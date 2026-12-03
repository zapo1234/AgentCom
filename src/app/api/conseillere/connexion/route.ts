import {
  cookieConnexion,
  cookieDeconnexion,
  estConnectee,
  motDePasseValide,
  posteConfigure,
} from "@/lib/conseillere";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET : la conseillère est-elle connectée ? Le poste est-il configuré ? */
export async function GET(req: Request) {
  return Response.json({ configure: posteConfigure(), connectee: estConnectee(req) });
}

/** POST { motDePasse } : connexion. */
export async function POST(req: Request) {
  if (!posteConfigure()) {
    return Response.json(
      { erreur: "Poste non configuré : ajoutez CONSEILLERE_MOT_DE_PASSE (8 caractères minimum) dans le fichier .env." },
      { status: 503 },
    );
  }
  const corps = await req.json().catch(() => ({}));
  const saisi = typeof corps.motDePasse === "string" ? corps.motDePasse : "";
  if (!motDePasseValide(saisi)) {
    // Petite pause : ralentit les essais de mots de passe à la chaîne.
    await new Promise((r) => setTimeout(r, 800));
    return Response.json({ erreur: "Mot de passe incorrect." }, { status: 401 });
  }
  return Response.json({ ok: true }, { headers: { "Set-Cookie": cookieConnexion() } });
}

/** DELETE : déconnexion. */
export async function DELETE() {
  return Response.json({ ok: true }, { headers: { "Set-Cookie": cookieDeconnexion() } });
}
