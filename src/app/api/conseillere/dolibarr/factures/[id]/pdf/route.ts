import { estConnectee } from "@/lib/conseillere";
import { ErreurDolibarr, lireFacture, pdfFacture } from "@/lib/dolibarr";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET : PDF d'une facture Dolibarr (ouvert dans un nouvel onglet). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!estConnectee(req)) return new Response("Non connectée.", { status: 401 });
  const { id } = await params;
  if (!/^\d{1,12}$/.test(id)) return new Response("Facture invalide.", { status: 400 });
  try {
    const facture = await lireFacture(id);
    if (!facture) return new Response("Facture introuvable.", { status: 404 });
    const pdf = await pdfFacture(facture);
    if (!pdf) return new Response("Le PDF de cette facture est introuvable dans Dolibarr (pas encore généré, ou fichier absent du serveur).", { status: 404 });
    const nom = pdf.nom.replace(/[^\w.-]/g, "_");
    return new Response(new Uint8Array(pdf.contenu), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${nom}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    const message = e instanceof ErreurDolibarr ? e.message : "Erreur pendant la lecture du PDF.";
    return new Response(message, { status: 502 });
  }
}
