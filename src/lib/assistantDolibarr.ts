/**
 * Assistant Dolibarr du poste conseillère, sans IA : il reconnaît des demandes types
 * (« recherche la cliente Durand », « infos de la commande 607061 », « facture de la commande 607061 »,
 * « produit vernis rouge », « combien de clients Colliship »…) et interroge l'API Dolibarr.
 *
 * Plus tard, Claude pourra remplacer cet interprète en utilisant les mêmes fonctions de lib/dolibarr.ts.
 */
import {
  type Client,
  type Commande,
  type Facture,
  type LigneACommander,
  type ModePaiement,
  type NouveauClient,
  type Produit,
  ErreurDolibarr,
  catalogueProduits,
  clientsSemblables,
  compterCommandes,
  compterFactures,
  dernieresCommandes,
  dernieresFactures,
  nomsDesClients,
  codeColliship,
  creerClient,
  creerEtValiderCommande,
  lireProduit,
  modesPaiement,
  chercherClients,
  chercherProduits,
  commandesDuClient,
  compterClients,
  derniersClients,
  dolibarrConfigure,
  facturesDeLaCommande,
  facturesDuClient,
  facturesParIdc,
  lireClient,
  lireCommande,
  trouverCommande,
  trouverFacture,
} from "./dolibarr";
import { normaliser } from "./recherche";
import { type Brouillon, type ProduitDemande, BROUILLON_VIDE, completer, lireInfos, manquants } from "./creationColliship";

export type Carte =
  | { type: "clients"; clients: (Client & { creeLe?: string | null })[] }
  | { type: "client"; client: Client; commandes: Commande[] }
  | { type: "commande"; commande: Commande; client: Client | null; factures: Facture[] }
  | { type: "facture"; facture: Facture; client: Client | null }
  | { type: "factures"; factures: Facture[]; client: Client | null; noms?: Record<string, string> }
  | { type: "commandes"; commandes: Commande[]; noms: Record<string, string> }
  | { type: "produits"; produits: Produit[]; recherche: string }
  | { type: "nombre"; libelle: string; total: number; plus: boolean }
  | {
      type: "creation";
      brouillon: Brouillon;
      codeClient: string;
      semblables: Client[];
      suggestions: (ProduitDemande & { produits: Produit[] })[];
      paiements: ModePaiement[];
    };

/** Ce dont on parlait juste avant (« et sa facture ? », « ses commandes »). */
export interface Contexte {
  clientId?: string;
  commandeId?: string;
  /** Création de client Colliship en cours : ce qui a déjà été donné. */
  creation?: Brouillon;
  /** « Je veux chercher des produits » : les noms tapés ensuite sont des produits. */
  sujet?: "produit";
}

export interface ReponseAssistant {
  texte: string;
  cartes?: Carte[];
  contexte?: Contexte;
}

export const AIDE =
  "Écrivez votre demande avec vos mots, je cherche directement dans Dolibarr. Par exemple :\n" +
  "• « Je cherche les clients qui s'appellent … » (nom, e-mail, téléphone, ville ou code postal)\n" +
  "• « Je veux les informations sur la commande numéro … » (référence CO…)\n" +
  "• « La facture de la commande … » (numéro de commande du site ou CO…) ou « la facture FA… »\n" +
  "• « Les factures du client … » (e-mail ou nom) : ses 5 dernières factures\n" +
  "• « Je cherche des produits … ou … : sont-ils en stock ? »\n" +
  "• « Combien de clients ? », « combien de nouveaux clients depuis 3 mois ? »\n" +
  "Après un résultat, vous pouvez enchaîner : « ses commandes », « et sa facture ? ».";

// Mots de la demande, à retirer pour garder ce qu'on cherche (« recherche si la cliente Durand existe » → « Durand »).
const MOTS_DE_LA_DEMANDE = new Set(
  (
    "recherche rechercher recherches cherche chercher cherches trouve trouver trouvez retrouve retrouver donne donner " +
    "donnez moi les la le l du de des d un une si existe existent existe-t-il est ce c que qu quel quelle quels quelles " +
    "il elle y a t info infos information informations renseignement renseignements sur fiche fiches client cliente " +
    "clients clientes tiers societe mme madame monsieur m mr mlle mademoiselle produit produits article articles ref " +
    "reference references stock stocks prix tarif tarifs pour avec svp stp merci bonjour peux peut tu pouvez vous me " +
    "afficher affiche montre montrer voir son sa ses leur dans nom appelle appelee qui s ok alors et au aux en par " +
    "detail details tout toutes tous a ou dispo disponible disponibles combien nombre nb total liste lister " +
    "appelle appellent appeles appelees nomme nommee nommes nommees prenom nom je j veux voudrais voulais aimerais " +
    "souhaite souhaiterais besoin cherchons cherche avoir savoir connaitre sont ils elles encore reste restant restants " +
    "quantite quantites qte disponibilite habite habitent habitant habitants vit vivent ville numero num no n " +
    "toujours bien est-ce svp merci concernant propos niveau etat"
  ).split(" "),
);

/** Ce que la conseillère cherche, tiré de sa phrase (majuscules et accents gardés). */
export function termeRecherche(message: string): string {
  return message
    .replace(/[?!,;:()"«»]/g, " ")
    .split(/[\s'’]+/)
    .map((m) => m.replace(/^[^\p{L}\p{N}@+]+|[^\p{L}\p{N}]+$/gu, ""))
    // « est-ce », « qu'il »… : on retire le mot si toutes ses parties sont des mots de la demande.
    .filter((m) => m && !normaliser(m).trim().split(" ").every((p) => MOTS_DE_LA_DEMANDE.has(p)))
    .join(" ")
    .trim();
}

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const REF_FACTURE = /\b(?:FA|AV)\d{4}-\d{3,}\b|\bTC\d*-\d{4}-\d{3,}\b/i;
const NUMERO_COMMANDE = /\b(CO\d{4}-\d{3,}|\d{3,})\b/i;

export const BONJOUR =
  "Bonjour, je suis votre assistant Dolibarr ! Je vous aide à retrouver les informations sur les clients, " +
  "leurs commandes, leurs factures et les produits (prix et stock). Que cherchez-vous ?";
export const PAS_COMPRIS_DOLIBARR =
  "Je n'ai pas compris votre demande. Précisez ce que vous cherchez : un client (nom, e-mail, ville), " +
  "une commande (référence CO…), une facture ou un produit.";

const SALUTATION =
  /^((bonjour|bonsoir|salut|hello|coucou|hey|bjr|slt|cc|re|rebonjour)( a (vous|toi|tous))?( (l )?(assistant|assistante|dolibarr|equipe))?( (ca va|comment ca va|comment allez vous))?)+$/;
const REMERCIEMENT = /^((merci|mercii|merci beaucoup|merci bien|super|parfait|top|ok|d accord|nickel|genial|tres bien|c est bon|bonne journee|bonne soiree|au revoir)\s*)+$/;

export function intention(
  message: string,
):
  | "bonjour"
  | "merci"
  | "aide"
  | "creation"
  | "comptage"
  | "commandesPeriode"
  | "facturesPeriode"
  | "facture"
  | "commande"
  | "produit"
  | "client"
  | "inconnue" {
  const n = normaliser(message);
  if (SALUTATION.test(n.trim())) return "bonjour";
  if (REMERCIEMENT.test(n.trim())) return "merci";
  if (/^(aide|help|exemples?|que sais tu faire|tu sais faire quoi|qu est ce que tu sais faire|menu)\b/.test(n.trim())) {
    return "aide";
  }
  if (/\b(cree|creer|creez|creation|nouvelle|faire|passer|saisir|enregistrer)\b.{0,30}\bcommandes?\b/.test(n)) {
    return "creation";
  }
  if (/\b(cree|creer|creez|creation|nouveau|nouvelle|ajouter|ajoute|enregistrer|enregistre)\b.{0,25}\b(client|cliente|colliship|coliship)\b/.test(n)) {
    return "creation";
  }
  if (/\b(combien|nombre|nb|total|compter|compte)\b/.test(n) && /\b(clients?|clientes?)\b/.test(n)) return "comptage";
  // « Nouveaux clients depuis 3 mois », « clients créés ce mois-ci »
  if (/\b(nouveaux|nouvelles|nouvel|nouvelle|recents?|recentes?)\s+(clients?|clientes?)\b|\b(clients?|clientes?)\s+(nouveaux|nouvelles|recents?|recentes?|crees?|creees?|inscrits?|inscrites?|arrives?|arrivees?|ajoutes?|ajoutees?)\b/.test(n)) {
    return "comptage";
  }
  // « Les clients depuis 3 mois », « clients du mois dernier », « les derniers clients »
  const quand = periode(message) !== null;
  const combien = /\b(combien|nombre|nb|total|compter|compte)\b/.test(n);
  if (/\b(clients?|clientes?)\b/.test(n) && (quand || /\b(derniers?|dernieres?)\s+(clients?|clientes?)\b/.test(n))) {
    return "comptage";
  }
  // « Combien de commandes ce mois ? », « les dernières commandes », « les commandes d'hier »
  if (/\bcommandes\b|\bcommande\b/.test(n) && !NUMERO_COMMANDE.test(message) && !/\b(ses|sa|son|leurs?)\b/.test(n)) {
    if (quand || combien || /\b(dernieres?|recentes?)\s+commandes?\b/.test(n)) return "commandesPeriode";
  }
  if (/\bfactures?\b/.test(n) && !REF_FACTURE.test(message) && !EMAIL.test(message) && !/\b(ses|sa|son|leurs?|client|cliente)\b/.test(n)) {
    if (quand || combien) return "facturesPeriode";
  }
  if (/\bfactures?\b/.test(n) || REF_FACTURE.test(message)) return "facture";
  // « Produits de la commande 607061 » : c'est la commande qu'on veut voir.
  if (/\bcommandes?\b/.test(n) && NUMERO_COMMANDE.test(message)) return "commande";
  if (/\b(produits?|articles?|ref|reference|references|stock|stocks|prix|tarifs?|dispo|disponibles?|disponibilite|rupture)\b/.test(n)) {
    return "produit";
  }
  if (/\bcommandes?\b/.test(n) || /\bCO\d{4}-\d{3,}\b/i.test(message)) return "commande";
  if (/\b(clients?|clientes?|tiers|fiche|existe|existent|mme|madame|monsieur|mr|mlle)\b/.test(n) || EMAIL.test(message)) {
    return "client";
  }
  if (/^\s*\d{3,}\s*$/.test(message)) return "commande";
  return "inconnue";
}

// ---------------------------------------------------------------------------
// Réponses
// ---------------------------------------------------------------------------

async function ficheClient(client: Client): Promise<ReponseAssistant> {
  const commandes = await commandesDuClient(client.id);
  return {
    texte: `J'ai trouvé la fiche de **${client.nom}**.`,
    cartes: [{ type: "client", client, commandes }],
    contexte: { clientId: client.id },
  };
}

async function rechercheClient(message: string): Promise<ReponseAssistant> {
  const email = EMAIL.exec(message)?.[0];
  const terme = email ?? termeRecherche(message);
  if (!terme) return { texte: "Quel client cherchez-vous ? Donnez un nom, un e-mail, un téléphone ou une ville." };
  const clients = await chercherClients(terme, 20);
  if (clients.length === 0) return { texte: `Aucun client trouvé pour « ${terme} » dans Dolibarr.` };
  if (clients.length === 1) return ficheClient(clients[0]);
  return {
    texte:
      clients.length === 20
        ? `Plus de 20 clients pour « ${terme} » : voici les 20 premiers. Précisez (prénom, ville, e-mail) pour affiner, ou cliquez sur un client.`
        : `${clients.length} clients trouvés pour « ${terme} ». Cliquez sur un client pour voir sa fiche.`,
    cartes: [{ type: "clients", clients }],
    // Plusieurs clients : « ses commandes » ne doit plus viser le client d'avant.
    contexte: {},
  };
}

async function detailCommande(commande: Commande): Promise<ReponseAssistant> {
  const [client, factures] = await Promise.all([
    commande.clientId ? lireClient(commande.clientId) : Promise.resolve(null),
    facturesDeLaCommande(commande),
  ]);
  return {
    texte: `Voici la commande **${commande.ref}**${commande.refClient ? ` (n° ${commande.refClient})` : ""}.`,
    cartes: [{ type: "commande", commande, client, factures }],
    contexte: { clientId: commande.clientId || undefined, commandeId: commande.id },
  };
}

/**
 * Numéro de commande du site (champ supplémentaire « idc » des factures, différent de la référence CO…) :
 * cherche les factures qui le portent et renvoie leurs cartes.
 */
async function parIdCommande(message: string): Promise<{ reponse: ReponseAssistant | null; candidats: string[] }> {
  const candidats = [
    ...new Set(
      termeRecherche(
        message
          .replace(/\b(factures?|commandes?|idc|id|identifiant|site|web|ce|cette|cet)\b/gi, " ")
          .replace(/(?<![\p{L}\p{N}])(derni[eè]re?s?|r[ée]centes?|plus|cinq|\d{1,2})(?![\p{L}\p{N}])/giu, " "),
      )
        .split(" ")
        .filter((m) => m.length >= 2),
    ),
  ].slice(0, 3);
  if (candidats.length === 0) return { reponse: null, candidats };
  const resultats = await Promise.all(candidats.map((c) => facturesParIdc(c)));
  const trouve = resultats.findIndex((r) => r.length > 0);
  if (trouve < 0) return { reponse: null, candidats };
  const factures = resultats[trouve];
  const numero = candidats[trouve];
  const clientId = factures[0].clientId;
  const client = clientId ? await lireClient(clientId) : null;
  return {
    candidats,
    reponse: {
      texte:
        factures.length === 1
          ? `Voici la facture de la commande **${numero}**.`
          : `La commande **${numero}** a ${factures.length} factures.`,
      cartes: factures.map((facture) => ({
        type: "facture" as const,
        facture,
        client: facture.clientId === clientId ? client : null,
      })),
      contexte: { clientId: clientId || undefined },
    },
  };
}

async function rechercheCommande(message: string, contexte: Contexte): Promise<ReponseAssistant> {
  // Pas de référence CO… : on regarde d'abord si c'est un numéro de commande du site (champ « idc » des factures).
  if (!/\bCO\d{4}-\d{3,}\b/i.test(message)) {
    const { reponse } = await parIdCommande(message);
    if (reponse) return reponse;
  }
  const numero = NUMERO_COMMANDE.exec(message)?.[1];
  if (numero) {
    const commande = await trouverCommande(numero);
    if (!commande) return { texte: `Aucune commande « ${numero} » dans Dolibarr (ni en référence, ni en référence client).` };
    return detailCommande(commande);
  }
  // « Ses commandes », « commandes de la cliente Durand »
  const terme = termeRecherche(message.replace(/\bcommandes?\b/gi, " "));
  let clientId = contexte.clientId;
  if (terme) {
    const clients = await chercherClients(terme);
    if (clients.length === 0) return { texte: `Aucun client trouvé pour « ${terme} ».` };
    if (clients.length > 1) {
      return { texte: "Plusieurs clients correspondent : choisissez-en un.", cartes: [{ type: "clients", clients }], contexte: {} };
    }
    clientId = clients[0].id;
  }
  if (!clientId) return { texte: "Quelle commande ? Donnez sa référence (CO…) ou le nom du client." };
  const client = await lireClient(clientId);
  if (!client) return { texte: "Je ne retrouve plus ce client dans Dolibarr." };
  return ficheClient(client);
}

/** Les 5 dernières factures d'un client. */
/** Nombre de factures demandé : « les 10 dernières factures » → 10 ; sinon 5 (au plus 50). */
function nombreDemande(message: string): number {
  const n = normaliser(message);
  const m = /\b(\d{1,2}|dix|vingt|quinze|cinq)\s+(?:dernieres?\s+|plus recentes?\s+)?factures?\b|\bfactures?\s+(?:les\s+)?(\d{1,2})\b|\b(?:les|ses)\s+(\d{1,2})\s+dernieres?\b/.exec(n);
  const mots: Record<string, number> = { cinq: 5, dix: 10, quinze: 15, vingt: 20 };
  const brut = m ? (m[1] ?? m[2] ?? m[3]) : "";
  const v = mots[brut] ?? Number(brut);
  return Number.isFinite(v) && v >= 1 ? Math.min(v, 50) : 5;
}

/** Les dernières factures d'un client (5 par défaut). */
async function facturesClient(client: Client, combien = 5): Promise<ReponseAssistant> {
  const factures = await facturesDuClient(client.id, combien);
  if (factures.length === 0) {
    return { texte: `**${client.nom}** n'a aucune facture dans Dolibarr.`, contexte: { clientId: client.id } };
  }
  return {
    texte:
      factures.length === 1
        ? `**${client.nom}** a une seule facture.`
        : factures.length < combien
          ? `**${client.nom}** a ${factures.length} factures :`
          : `Les ${factures.length} dernières factures de **${client.nom}** :`,
    cartes: [{ type: "factures", factures, client }],
    contexte: { clientId: client.id },
  };
}

/** « Factures du client x@y.fr », « factures de la cliente Durand » : retrouve le client puis ses factures. */
async function facturesDuClientCherche(terme: string, combien = 5): Promise<ReponseAssistant> {
  const clients = await chercherClients(terme, 20);
  if (clients.length === 0) return { texte: `Aucun client trouvé pour « ${terme} ».` };
  if (clients.length > 1) {
    return {
      texte: "Plusieurs clients correspondent : ouvrez le bon puis demandez « ses factures ».",
      cartes: [{ type: "clients", clients }],
      contexte: {},
    };
  }
  return facturesClient(clients[0], combien);
}

const MOTS_FACTURES_CLIENT = /\b(factures?|dernieres?|derniers?|recentes?|recents?|plus|cinq|dix|quinze|vingt|email|e-mail|mail|adresse|\d{1,2})\b/gi;

function normaliserPourClient(message: string): string {
  return message.replace(MOTS_FACTURES_CLIENT, " ").replace(/\b(derni[eè]res?|r[ée]centes?)\b/gi, " ");
}

async function rechercheFacture(message: string, contexte: Contexte): Promise<ReponseAssistant> {
  const ref = REF_FACTURE.exec(message)?.[0];
  if (ref) {
    const facture = await trouverFacture(ref.toUpperCase());
    if (!facture) return { texte: `Aucune facture « ${ref.toUpperCase()} » dans Dolibarr.` };
    const client = facture.clientId ? await lireClient(facture.clientId) : null;
    return {
      texte: `Voici la facture **${facture.ref}**.`,
      cartes: [{ type: "facture", facture, client }],
      contexte: { clientId: facture.clientId || undefined, commandeId: contexte.commandeId },
    };
  }
  const n = normaliser(message);
  const email = EMAIL.exec(message)?.[0];
  const combien = nombreDemande(message);
  if (email) return facturesDuClientCherche(email, combien);
  if (/\b(clients?|clientes?)\b/.test(n)) {
    const terme = termeRecherche(normaliserPourClient(message));
    if (terme) return facturesDuClientCherche(terme, combien);
    if (contexte.clientId) {
      const client = await lireClient(contexte.clientId);
      if (client) return facturesClient(client, combien);
    }
  }
  if (!/\bCO\d{4}-\d{3,}\b/i.test(message)) {
    const { reponse, candidats } = await parIdCommande(message);
    if (reponse) return reponse;
    // « Ses factures », « ses 5 dernières factures », « sa facture » juste après une fiche client :
    // ses 5 dernières factures (« sa facture » juste après une commande reste la facture de la commande).
    const surLaCommande = !!contexte.commandeId && /\b(sa|la|cette)\s+facture\b/.test(n) && !/\bfactures\b/.test(n);
    if (candidats.length === 0 && contexte.clientId && !surLaCommande) {
      const client = await lireClient(contexte.clientId);
      if (client) return facturesClient(client, combien);
    }
    // « Les factures de Durand » : pas un numéro de commande, peut-être un nom de client.
    const terme = termeRecherche(normaliserPourClient(message));
    if (terme && !/\d/.test(terme) && !/\bcommandes?\b/.test(n)) return facturesDuClientCherche(terme, combien);
    // Pas de facture avec ce numéro de commande : si c'est un numéro, on essaie encore les commandes Dolibarr.
    if (candidats.length > 0 && !candidats.some((c) => NUMERO_COMMANDE.test(c))) {
      return { texte: `Aucune facture avec le numéro de commande « ${candidats.join(" ")} » dans Dolibarr.` };
    }
  }
  const numero = NUMERO_COMMANDE.exec(message)?.[1];
  let commande: Commande | null = null;
  if (numero) {
    commande = await trouverCommande(numero);
    if (!commande) return { texte: `Aucune facture avec le numéro de commande « ${numero} » dans Dolibarr.` };
  } else if (contexte.commandeId) {
    commande = await lireCommande(contexte.commandeId);
  }
  if (!commande) {
    return { texte: "De quelle commande voulez-vous la facture ? Donnez sa référence (CO…), ou celle de la facture (FA…)." };
  }
  const [factures, client] = await Promise.all([
    facturesDeLaCommande(commande),
    commande.clientId ? lireClient(commande.clientId) : Promise.resolve(null),
  ]);
  const nouveauContexte = { clientId: commande.clientId || undefined, commandeId: commande.id };
  if (factures.length === 0) {
    return { texte: `La commande **${commande.ref}** n'a pas encore de facture dans Dolibarr.`, contexte: nouveauContexte };
  }
  return {
    texte:
      factures.length === 1
        ? `Voici la facture de la commande **${commande.ref}**.`
        : `La commande **${commande.ref}** a ${factures.length} factures.`,
    cartes: factures.map((facture) => ({ type: "facture" as const, facture, client })),
    contexte: nouveauContexte,
  };
}

async function rechercheProduit(message: string): Promise<ReponseAssistant> {
  const n = normaliser(message);
  const veutLeStock = /\b(stock|stocks|dispo|disponible|disponibles|disponibilite|reste|restant|rupture|en vente)\b/.test(n);
  // « vernis ou gel », « vernis, gel et lampe » → plusieurs recherches.
  const groupes = message
    .split(/\s+(?:ou|et|ainsi que)\s+|[,;/]/i)
    .map((g) => termeRecherche(g))
    .filter(Boolean);
  if (groupes.length === 0) {
    return { texte: "Quel produit cherchez-vous ? Donnez un nom ou une référence.", contexte: { sujet: "produit" } };
  }
  const vus = new Set<string>();
  const produits: Produit[] = [];
  for (const g of groupes.slice(0, 4)) {
    for (const p of await chercherProduits(g, groupes.length > 1 ? 8 : 15)) {
      if (!vus.has(p.id)) {
        vus.add(p.id);
        produits.push(p);
      }
    }
  }
  const libelle = groupes.map((g) => `« ${g} »`).join(" ou ");
  if (produits.length === 0) return { texte: `Aucun produit trouvé pour ${libelle}.`, contexte: { sujet: "produit" } };
  let texte = `${produits.length} produit${produits.length > 1 ? "s" : ""} pour ${libelle}.`;
  if (veutLeStock) {
    const enStock = produits.filter((p) => p.stock !== null && p.stock > 0).length;
    const rupture = produits.filter((p) => p.stock !== null && p.stock <= 0).length;
    texte += ` **${enStock} en stock**${rupture ? `, **${rupture} en rupture**` : ""}.`;
  }
  return { texte, cartes: [{ type: "produits", produits, recherche: groupes.join(" ou ") }], contexte: { sujet: "produit" } };
}

const CHIFFRES: Record<string, number> = {
  un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10, onze: 11, douze: 12,
};

/** Début de la période demandée (« depuis 3 mois », « ce mois-ci », « depuis le 01/09/2026 »…), ou null. */
export function periode(message: string, maintenant = new Date()): { depuis: Date; libelle: string } | null {
  const n = normaliser(message);
  const d = new Date(maintenant);
  d.setHours(0, 0, 0, 0);
  const jourFr = (x: Date) => x.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });

  const date = /\bdepuis (?:le )?(\d{1,2})[\/. -](\d{1,2})(?:[\/. -](\d{2,4}))?\b/.exec(n);
  if (date) {
    const an = date[3] ? (date[3].length === 2 ? 2000 + Number(date[3]) : Number(date[3])) : d.getFullYear();
    const x = new Date(an, Number(date[2]) - 1, Number(date[1]));
    if (!Number.isNaN(x.getTime())) return { depuis: x, libelle: `depuis le ${jourFr(x)}` };
  }
  const duree = /\b(\d{1,3}|un|une|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze|douze) (derniers? |dernieres? )?(jours?|semaines?|mois|ans?|annees?)\b/.exec(n);
  if (duree) {
    const nb = CHIFFRES[duree[1]] ?? Number(duree[1]);
    const unite = duree[3];
    if (unite.startsWith("jour")) d.setDate(d.getDate() - nb);
    else if (unite.startsWith("semaine")) d.setDate(d.getDate() - 7 * nb);
    else if (unite === "mois") d.setMonth(d.getMonth() - nb);
    else d.setFullYear(d.getFullYear() - nb);
    const mot = unite === "mois" ? "mois" : unite.replace(/s$/, "") + (nb > 1 ? "s" : "");
    const feminin = unite.startsWith("semaine") || unite.startsWith("annee");
    const motFr = mot.replace(/^annee/, "année");
    return { depuis: d, libelle: nb === 1 ? `depuis 1 ${motFr}` : `ces ${nb} ${feminin ? "dernières" : "derniers"} ${motFr}` };
  }
  if (/\b(aujourd hui|ce jour)\b/.test(n)) return { depuis: d, libelle: "aujourd'hui" };
  if (/\bhier\b/.test(n)) {
    d.setDate(d.getDate() - 1);
    return { depuis: d, libelle: "depuis hier" };
  }
  if (/\bcette semaine\b/.test(n)) {
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return { depuis: d, libelle: "cette semaine" };
  }
  if (/\b(le |du )?mois dernier\b/.test(n)) {
    d.setDate(1);
    d.setMonth(d.getMonth() - 1);
    return { depuis: d, libelle: "depuis le début du mois dernier" };
  }
  if (/\bce mois\b/.test(n)) {
    d.setDate(1);
    return { depuis: d, libelle: "ce mois-ci" };
  }
  if (/\b(l )?annee derniere\b/.test(n)) {
    return { depuis: new Date(d.getFullYear() - 1, 0, 1), libelle: "depuis le début de l'année dernière" };
  }
  if (/\bcette annee\b/.test(n)) return { depuis: new Date(d.getFullYear(), 0, 1), libelle: "cette année" };
  return null;
}

/** « Combien de clients ? » (total) ou « nouveaux clients depuis 3 mois » (créés sur la période). */
async function comptage(message: string): Promise<ReponseAssistant> {
  const n = normaliser(message);
  let p = periode(message);
  // « Nouveaux clients » sans période : les 3 derniers mois.
  if (!p && /\b(nouveaux|nouvelles|nouvel|nouvelle|recents?|recentes?|derniers?|dernieres?|crees?|creees?|inscrits?|inscrites?|arrives?|arrivees?|ajoutes?|ajoutees?)\b/.test(n)) {
    p = periode("3 derniers mois");
  }
  if (!p) {
    const total = await compterClients();
    const libelle = "Clients au total dans Dolibarr";
    return {
      texte: `${libelle} : **${total.toLocaleString("fr-FR")}**.`,
      cartes: [{ type: "nombre", libelle, total, plus: false }],
    };
  }
  // « Le nom des clients », « la liste », « qui sont… » : on en montre plus.
  const liste = /\b(noms?|liste|lister|qui|quels?|quelles?|affiche|montre|donne|voir|connaitre)\b/.test(n);
  const [total, recents] = await Promise.all([compterClients(p.depuis), derniersClients(p.depuis, liste ? 50 : 10)]);
  const libelle = `Nouveaux clients ${p.libelle}`;
  const cartes: Carte[] = [{ type: "nombre", libelle, total, plus: false }];
  if (recents.length > 0) cartes.push({ type: "clients", clients: recents });
  return {
    texte:
      `${libelle} : **${total.toLocaleString("fr-FR")}**.` +
      (recents.length === 0
        ? ""
        : recents.length >= total
          ? " Les voici, du plus récent au plus ancien."
          : ` Voici les ${recents.length} plus récents. Pour une période plus courte : « clients de cette semaine », « clients d'aujourd'hui ».`),
    cartes,
    contexte: {},
  };
}

/** « Combien de commandes ce mois ? », « les dernières commandes », « les commandes d'hier » */
async function commandesPeriode(message: string): Promise<ReponseAssistant> {
  const p = periode(message);
  const [total, commandes] = await Promise.all([compterCommandes(p?.depuis), dernieresCommandes(p?.depuis, 20)]);
  const noms = await nomsDesClients(commandes.map((c) => c.clientId));
  const libelle = p ? `Commandes ${p.libelle.replace(/^depuis /, "depuis ")}` : "Commandes au total";
  return {
    texte:
      `${libelle} : **${total.toLocaleString("fr-FR")}**.` +
      (commandes.length ? ` Voici les ${commandes.length === total ? "" : `${commandes.length} `}plus récentes.` : ""),
    cartes: [{ type: "nombre", libelle, total, plus: false }, ...(commandes.length ? [{ type: "commandes" as const, commandes, noms }] : [])],
    contexte: {},
  };
}

/** « Combien de factures ce mois ? », « les factures d'hier » */
async function facturesPeriode(message: string): Promise<ReponseAssistant> {
  const p = periode(message);
  const [total, factures] = await Promise.all([compterFactures(p?.depuis), dernieresFactures(p?.depuis, 20)]);
  const noms = await nomsDesClients(factures.map((f) => f.clientId));
  const libelle = p ? `Factures ${p.libelle}` : "Factures au total";
  return {
    texte:
      `${libelle} : **${total.toLocaleString("fr-FR")}**.` +
      (factures.length ? ` Voici les ${factures.length === total ? "" : `${factures.length} `}plus récentes.` : ""),
    cartes: [{ type: "nombre", libelle, total, plus: false }, ...(factures.length ? [{ type: "factures" as const, factures, client: null, noms }] : [])],
    contexte: {},
  };
}

/** Fiche d'un client choisi dans une liste. */
export async function ouvrirClient(id: string): Promise<ReponseAssistant> {
  try {
    const client = await lireClient(id);
    return client ? await ficheClient(client) : { texte: "Ce client n'existe plus dans Dolibarr." };
  } catch (e) {
    if (e instanceof ErreurDolibarr) return { texte: `⚠️ ${e.message}` };
    console.error("[dolibarr] Erreur inattendue :", e);
    return { texte: "⚠️ Une erreur inattendue est survenue pendant la recherche dans Dolibarr." };
  }
}

// ---------------------------------------------------------------------------
// Création d'un client Colliship et de sa commande
// ---------------------------------------------------------------------------

function resumeBrouillon(b: Brouillon): string {
  return [
    [b.prenom, b.nom].filter(Boolean).join(" "),
    b.adresse,
    [b.codePostal, b.ville].filter(Boolean).join(" "),
    b.telephone,
    b.email,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Demande ce qui manque, ou ouvre la fiche à vérifier avec le choix des produits. */
async function etapeCreation(b: Brouillon): Promise<ReponseAssistant> {
  const manque = manquants(b);
  if (manque.length > 0) {
    const note = resumeBrouillon(b);
    if (!note) {
      return {
        texte:
          "Créons la commande Colliship ! Donnez-moi les infos du client, à la suite ou une par ligne : " +
          "**prénom, nom, adresse, code postal, ville** (téléphone et e-mail facultatifs), et les produits si vous les connaissez.\n" +
          "Exemple : « Julie Dupont 12 rue des Lilas 13001 Marseille 2 vernis rouge 1 lampe UV »\n" +
          "(ou « annuler » pour arrêter)",
        contexte: { creation: b },
      };
    }
    return {
      texte:
        (note ? `J'ai noté : **${note}**.\n` : "Création d'un client Colliship.\n") +
        `Il me manque ${manque.join(", ")}. Écrivez-${manque.length > 1 ? "les" : "le"} ici, par exemple « Ville : Marseille » ` +
        "(ou « annuler » pour arrêter).",
      contexte: { creation: b },
    };
  }
  const client: NouveauClient = b;
  const [codeClient, semblables, paiements, suggestions] = await Promise.all([
    codeColliship(b.nom),
    clientsSemblables(client),
    modesPaiement(),
    Promise.all(b.produits.map(async (p) => ({ ...p, produits: (await catalogueProduits(p.recherche, 0, 10)).produits }))),
  ]);
  return {
    texte:
      "Vérifiez la fiche du client, sélectionnez les produits dans la liste, puis appuyez sur **Valider la commande**." +
      (semblables.length ? "\n⚠️ Des clients qui ressemblent existent déjà : vous pouvez utiliser l'un d'eux." : ""),
    cartes: [{ type: "creation", brouillon: b, codeClient, semblables, suggestions, paiements }],
    contexte: {},
  };
}

export interface DemandeCommande {
  /** Client existant choisi, ou nouveau client à créer. */
  clientId?: string;
  client?: NouveauClient;
  lignes: { id: string; quantite: number }[];
  paiement: string;
  conseillere: string;
}

/** Bouton « Valider la commande » : crée le client (si nouveau), puis la commande validée. */
export async function commanderColliship(d: DemandeCommande): Promise<ReponseAssistant & { clientCreeId?: string }> {
  let clientCreeId: string | undefined;
  try {
    const [produits, paiements] = await Promise.all([Promise.all(d.lignes.map((l) => lireProduit(l.id))), modesPaiement()]);
    const lignes: LigneACommander[] = [];
    for (let i = 0; i < d.lignes.length; i++) {
      const produit = produits[i];
      if (!produit) return { texte: "⚠️ Un des produits choisis n'existe plus dans Dolibarr : retirez-le et réessayez." };
      lignes.push({ produit, quantite: d.lignes[i].quantite });
    }
    const paiement = paiements.find((p) => p.code === d.paiement);
    let clientId = d.clientId;
    let codeClient = "";
    if (!clientId && d.client) {
      codeClient = await codeColliship(d.client.nom);
      clientId = await creerClient(d.client, codeClient, paiement?.id);
      clientCreeId = clientId;
    }
    if (!clientId) return { texte: "⚠️ Aucun client pour cette commande." };
    const note = `Commande Colliship créée depuis le poste conseillère${d.conseillere ? ` par ${d.conseillere}` : ""}.`;
    const commande = await creerEtValiderCommande(clientId, lignes, paiement?.id, note);
    const client = await lireClient(clientId);
    return {
      texte:
        `✅ Commande **${commande.ref}** créée et validée` +
        (client ? ` pour **${client.nom}**` : "") +
        (codeClient ? ` (nouveau client, code **${codeClient}**)` : client?.codeClient ? ` (code ${client.codeClient})` : "") +
        (paiement ? `, paiement : ${paiement.libelle}` : "") +
        ".",
      cartes: [{ type: "commande", commande, client, factures: [] }],
      contexte: { clientId, commandeId: commande.id },
      clientCreeId,
    };
  } catch (e) {
    const raison = e instanceof ErreurDolibarr ? e.message : "Erreur inattendue.";
    if (!(e instanceof ErreurDolibarr)) console.error("[dolibarr] Création de commande :", e);
    return {
      texte: clientCreeId
        ? `⚠️ Le client a bien été créé, mais pas la commande : ${raison} Vous pouvez réessayer, le client ne sera pas recréé.`
        : `⚠️ Rien n'a été créé : ${raison}`,
      clientCreeId,
    };
  }
}

/** Recherche de produits depuis la fiche de création (tout le catalogue si la recherche est vide). */
export async function produitsPourCommande(recherche: string, page = 0): Promise<{ produits: Produit[]; plus: boolean }> {
  return catalogueProduits(recherche, page, 20);
}

/** Répond à une demande de la conseillère. */
export async function repondreDolibarr(message: string, contexte: Contexte = {}): Promise<ReponseAssistant> {
  const reponse = await repondre(message, contexte);
  // Sans nouveau contexte, on garde le client / la commande en cours, mais plus le sujet « produit ».
  return reponse.contexte ? reponse : { ...reponse, contexte: { clientId: contexte.clientId, commandeId: contexte.commandeId } };
}

async function repondre(message: string, contexte: Contexte): Promise<ReponseAssistant> {
  if (!dolibarrConfigure()) {
    return {
      texte:
        "Dolibarr n'est pas encore configuré : ajoutez **DOLIBARR_URL** et **DOLIBARR_API_KEY** dans le fichier .env, puis relancez l'application.",
    };
  }
  try {
    // Création de client Colliship en cours : la conseillère complète les infos manquantes.
    if (contexte.creation) {
      if (/^(annule|annuler|stop|laisse tomber|abandonne|abandonner|non merci)\b/.test(normaliser(message).trim())) {
        return { texte: "D'accord, j'annule la création du client.", contexte: {} };
      }
      if (intention(message) !== "creation") return await etapeCreation(completer(contexte.creation, message));
    }
    switch (intention(message)) {
      case "bonjour":
        return { texte: BONJOUR };
      case "merci":
        return { texte: "Avec plaisir ! N'hésitez pas si vous avez une autre recherche." };
      case "aide":
        return { texte: AIDE };
      case "creation":
        return await etapeCreation({ ...BROUILLON_VIDE, ...lireInfos(message), produits: lireInfos(message).produits ?? [] });
      case "comptage":
        return await comptage(message);
      case "commandesPeriode":
        return await commandesPeriode(message);
      case "facturesPeriode":
        return await facturesPeriode(message);
      case "facture":
        return await rechercheFacture(message, contexte);
      case "produit":
        return await rechercheProduit(message);
      case "commande":
        return await rechercheCommande(message, contexte);
      case "client":
        return await rechercheClient(message);
      default: {
        // Juste après « je veux chercher des produits » : un nom seul est un produit.
        if (contexte.sujet === "produit") return await rechercheProduit(message);
        // Ni « client » ni « produit » dans la phrase (« vernis rouge », « Martin ») :
        // si c'est un nom de produit, on montre seulement les produits ; sinon on cherche les clients.
        const terme = termeRecherche(message);
        // Un numéro seul (« xx-xx-12345-12 ») : peut-être un numéro de commande du site.
        if (terme && !terme.includes(" ") && /[\d-]/.test(terme)) {
          const { reponse } = await parIdCommande(terme);
          if (reponse) return reponse;
        }
        if (terme && terme.split(" ").length <= 5) {
          const produits = await chercherProduits(terme, 15);
          if (produits.length > 0) {
            return {
              texte:
                `${produits.length} produit${produits.length > 1 ? "s" : ""} pour « ${terme} ». ` +
                `(Vous cherchiez un client ? Écrivez « client ${terme} ».)`,
              cartes: [{ type: "produits", produits, recherche: terme }],
              contexte: { sujet: "produit" },
            };
          }
          const clients = await chercherClients(terme, 20);
          if (clients.length === 1) return ficheClient(clients[0]);
          if (clients.length > 1) {
            return {
              texte: `${clients.length === 20 ? "Au moins 20" : clients.length} clients pour « ${terme} ».`,
              cartes: [{ type: "clients", clients }],
              contexte: {},
            };
          }
          return { texte: `Rien trouvé dans Dolibarr pour « ${terme} » (ni client, ni produit).` };
        }
        return { texte: PAS_COMPRIS_DOLIBARR };
      }
    }
  } catch (e) {
    if (e instanceof ErreurDolibarr) return { texte: `⚠️ ${e.message}` };
    console.error("[dolibarr] Erreur inattendue :", e);
    return { texte: "⚠️ Une erreur inattendue est survenue pendant la recherche dans Dolibarr." };
  }
}
