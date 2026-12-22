import {
  type Contexte,
  commanderColliship,
  ouvrirClient,
  produitsPourCommande,
  repondreDolibarr,
} from "@/lib/assistantDolibarr";
import { type Brouillon, BROUILLON_VIDE } from "@/lib/creationColliship";
import { ErreurDolibarr } from "@/lib/dolibarr";
import { estConnectee } from "@/lib/conseillere";
import { dolibarrConfigure } from "@/lib/dolibarr";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LONGUEUR_MAX = 1500;
const ID = /^\d{1,12}$/;
const CODE_PAIEMENT = /^[A-Za-z0-9]{1,12}$/;

/** Texte court venant du navigateur : sans caractères de contrôle, longueur limitée. */
function court(v: unknown, max = 120): string {
  return typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "";
}

function lireBrouillon(v: unknown): Brouillon | undefined {
  if (!v || typeof v !== "object") return undefined;
  const b = v as Record<string, unknown>;
  const produits = Array.isArray(b.produits)
    ? b.produits
        .slice(0, 30)
        .map((p) => p as Record<string, unknown>)
        .map((p) => ({ quantite: Math.min(999, Math.max(1, Math.floor(Number(p.quantite) || 1))), recherche: court(p.recherche, 60) }))
        .filter((p) => p.recherche)
    : [];
  return {
    ...BROUILLON_VIDE,
    prenom: court(b.prenom),
    nom: court(b.nom),
    adresse: court(b.adresse, 200),
    codePostal: court(b.codePostal, 10),
    ville: court(b.ville),
    telephone: court(b.telephone, 30),
    email: court(b.email),
    paiement: CODE_PAIEMENT.test(court(b.paiement)) ? court(b.paiement) : "DONS",
    produits,
  };
}

/** GET : Dolibarr est-il configuré ? */
export async function GET(req: Request) {
  if (!estConnectee(req)) return Response.json({ erreur: "Non connectée." }, { status: 401 });
  return Response.json({ configure: dolibarrConfigure() });
}

/**
 * POST { message, contexte } : demande de la conseillère (« recherche la cliente Durand »…).
 * POST { clientId } : ouvre la fiche d'un client choisi dans une liste.
 */
export async function POST(req: Request) {
  if (!estConnectee(req)) return Response.json({ erreur: "Non connectée." }, { status: 401 });
  let corps: {
    message?: unknown;
    contexte?: unknown;
    clientId?: unknown;
    action?: unknown;
    recherche?: unknown;
    client?: unknown;
    lignes?: unknown;
    paiement?: unknown;
    conseillere?: unknown;
  };
  try {
    corps = await req.json();
  } catch {
    return Response.json({ erreur: "Requête invalide." }, { status: 400 });
  }

  // Fiche de création : recherche de produits.
  if (corps.action === "produits") {
    const recherche = court(corps.recherche, 60);
    const page = Math.min(500, Math.max(0, Math.floor(Number((corps as { page?: unknown }).page) || 0)));
    try {
      return Response.json(await produitsPourCommande(recherche, page));
    } catch (e) {
      return Response.json({ erreur: e instanceof ErreurDolibarr ? e.message : "Recherche impossible." }, { status: 502 });
    }
  }

  // Fiche de création : bouton « Valider la commande ».
  if (corps.action === "commander") {
    const lignes = Array.isArray(corps.lignes)
      ? corps.lignes.slice(0, 50).map((l) => {
          const x = (l ?? {}) as Record<string, unknown>;
          return { id: String(x.id ?? ""), quantite: Math.floor(Number(x.quantite)) };
        })
      : [];
    if (lignes.length === 0) return Response.json({ erreur: "Ajoutez au moins un produit." }, { status: 400 });
    if (lignes.some((l) => !ID.test(l.id) || !(l.quantite >= 1 && l.quantite <= 999))) {
      return Response.json({ erreur: "Produit ou quantité invalide." }, { status: 400 });
    }
    const paiement = court(corps.paiement, 12);
    if (!CODE_PAIEMENT.test(paiement)) return Response.json({ erreur: "Moyen de paiement invalide." }, { status: 400 });
    const clientId = typeof corps.clientId === "string" && ID.test(corps.clientId) ? corps.clientId : undefined;
    const client = clientId ? undefined : lireBrouillon(corps.client);
    if (!clientId && (!client || !client.prenom || !client.nom || !client.adresse || !client.codePostal || !client.ville)) {
      return Response.json({ erreur: "Infos du client incomplètes (prénom, nom, adresse, code postal, ville)." }, { status: 400 });
    }
    return Response.json(
      await commanderColliship({ clientId, client, lignes, paiement, conseillere: court(corps.conseillere, 40) }),
    );
  }

  if (typeof corps.clientId === "string" || typeof corps.clientId === "number") {
    const id = String(corps.clientId);
    if (!ID.test(id)) return Response.json({ erreur: "Client invalide." }, { status: 400 });
    return Response.json(await ouvrirClient(id));
  }

  const message = typeof corps.message === "string" ? corps.message.trim() : "";
  if (!message) return Response.json({ erreur: "Demande vide." }, { status: 400 });
  if (message.length > LONGUEUR_MAX) {
    return Response.json({ erreur: `Demande trop longue (${LONGUEUR_MAX} caractères maximum).` }, { status: 400 });
  }
  // Contexte : identifiants Dolibarr seulement.
  const brut = (corps.contexte ?? {}) as Record<string, unknown>;
  const contexte: Contexte = {};
  if (typeof brut.clientId === "string" && ID.test(brut.clientId)) contexte.clientId = brut.clientId;
  if (typeof brut.commandeId === "string" && ID.test(brut.commandeId)) contexte.commandeId = brut.commandeId;
  if (brut.sujet === "produit") contexte.sujet = "produit";
  const creation = lireBrouillon(brut.creation);
  if (creation) contexte.creation = creation;

  return Response.json(await repondreDolibarr(message, contexte));
}
