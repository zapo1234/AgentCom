/**
 * Connexion à l'API REST de Dolibarr : lectures, et création de clients Colliship et de leurs commandes.
 *
 * Variables d'environnement :
 *   DOLIBARR_URL      adresse de Dolibarr, par exemple https://erp.exemple.com (sans /api/index.php)
 *   DOLIBARR_API_KEY  clé API d'un utilisateur Dolibarr dédié (envoyée dans l'en-tête DOLAPIKEY)
 */

const DELAI_MS = 10_000;

function configuration(): { base: string; cle: string } | null {
  const url = (process.env.DOLIBARR_URL ?? "").trim().replace(/\/+$/, "");
  const cle = (process.env.DOLIBARR_API_KEY ?? "").trim();
  if (!url || !cle) return null;
  const base = /\/api\/index\.php$/.test(url) ? url : `${url}/api/index.php`;
  return { base, cle };
}

export function dolibarrConfigure(): boolean {
  return configuration() !== null;
}

export class ErreurDolibarr extends Error {}

/** Appel GET à l'API. Une réponse 404 de Dolibarr veut dire « aucun résultat » : on renvoie null. */
async function lire<T>(chemin: string, params: Record<string, string | number | undefined> = {}): Promise<T | null> {
  const config = configuration();
  if (!config) throw new ErreurDolibarr("Dolibarr n'est pas configuré.");
  const url = new URL(`${config.base}/${chemin.replace(/^\//, "")}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  let reponse: Response;
  try {
    reponse = await fetch(url, {
      headers: { Accept: "application/json", DOLAPIKEY: config.cle },
      signal: AbortSignal.timeout(DELAI_MS),
      cache: "no-store",
    });
  } catch (e) {
    console.error("[dolibarr] Connexion impossible :", (e as Error).message);
    throw new ErreurDolibarr("Dolibarr ne répond pas.");
  }
  if (reponse.status === 404) return null;
  if (reponse.status === 401 || reponse.status === 403) {
    throw new ErreurDolibarr("Dolibarr refuse l'accès : vérifiez la clé API et les droits de l'utilisateur.");
  }
  if (!reponse.ok) {
    console.error(`[dolibarr] ${chemin} : réponse ${reponse.status}`);
    throw new ErreurDolibarr(`Dolibarr a répondu par une erreur (${reponse.status}).`);
  }
  return (await reponse.json()) as T;
}

/** Appel POST à l'API (création). Le message d'erreur de Dolibarr est repris pour la conseillère. */
async function ecrire<T>(chemin: string, corps: object): Promise<T> {
  const config = configuration();
  if (!config) throw new ErreurDolibarr("Dolibarr n'est pas configuré.");
  let reponse: Response;
  try {
    reponse = await fetch(`${config.base}/${chemin.replace(/^\//, "")}`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", DOLAPIKEY: config.cle },
      body: JSON.stringify(corps),
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
  } catch (e) {
    console.error("[dolibarr] Connexion impossible :", (e as Error).message);
    throw new ErreurDolibarr("Dolibarr ne répond pas.");
  }
  const contenu = await reponse.text();
  if (!reponse.ok) {
    let detail = "";
    try {
      const j = JSON.parse(contenu) as { error?: { message?: string } };
      detail = j.error?.message ?? "";
    } catch {
      /* réponse non JSON */
    }
    console.error(`[dolibarr] POST ${chemin} : réponse ${reponse.status} ${detail}`);
    if (reponse.status === 401 || reponse.status === 403) {
      throw new ErreurDolibarr("Dolibarr refuse la création : la clé API n'a pas les droits nécessaires.");
    }
    throw new ErreurDolibarr(`Dolibarr a refusé la création (${reponse.status})${detail ? ` : ${detail.slice(0, 200)}` : ""}.`);
  }
  return (contenu ? JSON.parse(contenu) : null) as T;
}

// ---------------------------------------------------------------------------
// Petits outils
// ---------------------------------------------------------------------------

/** Texte sûr pour un filtre Dolibarr (sqlfilters) : lettres, chiffres, espace, @ . _ + - seulement. */
function propre(texte: string): string {
  return texte.replace(/[^\p{L}\p{N} @._+-]/gu, "").trim().slice(0, 60);
}

const nombre = (v: unknown): number => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? n : 0;
};
const texte = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
/** Dolibarr renvoie les dates en secondes depuis 1970. */
const date = (v: unknown): string | null => {
  const n = nombre(v);
  return n > 0 ? new Date(n * 1000).toISOString() : null;
};

// ---------------------------------------------------------------------------
// Types renvoyés à l'interface
// ---------------------------------------------------------------------------

export interface Client {
  id: string;
  nom: string;
  email: string;
  telephone: string;
  adresse: string;
  codePostal: string;
  ville: string;
  codeClient: string;
}

export interface LigneDocument {
  ref: string;
  libelle: string;
  quantite: number;
  prixUnitaireHt: number;
  totalTtc: number;
}

export interface Commande {
  id: string;
  ref: string;
  refClient: string;
  date: string | null;
  statut: string;
  totalHt: number;
  totalTtc: number;
  clientId: string;
  lignes: LigneDocument[];
  facturesIds: string[];
}

export interface Facture {
  id: string;
  ref: string;
  /** Champs supplémentaires de la facture : « idw » (Id Commande du site), « idc » (Id Coupons),
   *  « prepa » (préparateur) et « emba » (emballeur). */
  idw: string;
  idc: string;
  preparateur: string;
  emballeur: string;
  refClient: string;
  date: string | null;
  statut: string;
  payee: boolean;
  totalHt: number;
  totalTtc: number;
  resteAPayer: number;
  clientId: string;
  lignes: LigneDocument[];
  pdf: string | null;
}

export interface Produit {
  id: string;
  ref: string;
  libelle: string;
  prixHt: number;
  tauxTva: number;
  prixTtc: number;
  stock: number | null;
}

// ---------------------------------------------------------------------------
// Conversion des objets Dolibarr
// ---------------------------------------------------------------------------

type Brut = Record<string, unknown>;

function versClient(t: Brut): Client {
  return {
    id: texte(t.id),
    nom: texte(t.name ?? t.nom),
    email: texte(t.email),
    telephone: texte(t.phone ?? t.phone_mobile),
    adresse: texte(t.address),
    codePostal: texte(t.zip),
    ville: texte(t.town),
    codeClient: texte(t.code_client),
  };
}

function versLignes(lignes: unknown): LigneDocument[] {
  if (!Array.isArray(lignes)) return [];
  return lignes.map((l: Brut) => ({
    ref: texte(l.product_ref ?? l.ref),
    libelle: texte(l.product_label ?? l.libelle ?? l.label ?? l.desc ?? l.description).replace(/<[^>]+>/g, ""),
    quantite: nombre(l.qty),
    prixUnitaireHt: nombre(l.subprice),
    totalTtc: nombre(l.total_ttc),
  }));
}

const STATUTS_COMMANDE: Record<string, string> = {
  "-1": "Annulée",
  "0": "Brouillon",
  "1": "Validée",
  "2": "En cours d'expédition",
  "3": "Livrée",
};
const STATUTS_FACTURE: Record<string, string> = {
  "0": "Brouillon",
  "1": "Impayée",
  "2": "Payée",
  "3": "Abandonnée",
};

function versCommande(c: Brut): Commande {
  const liens = (c.linkedObjectsIds as Record<string, Record<string, unknown>> | undefined) ?? {};
  return {
    id: texte(c.id),
    ref: texte(c.ref),
    refClient: texte(c.ref_client ?? c.ref_customer),
    date: date(c.date_commande ?? c.date),
    statut: STATUTS_COMMANDE[texte(c.statut ?? c.status)] ?? texte(c.statut ?? c.status),
    totalHt: nombre(c.total_ht),
    totalTtc: nombre(c.total_ttc),
    clientId: texte(c.socid),
    lignes: versLignes(c.lines),
    facturesIds: Object.values(liens.facture ?? {}).map(texte).filter(Boolean),
  };
}

function versFacture(f: Brut): Facture {
  const statut = texte(f.statut ?? f.status);
  const payee = texte(f.paye) === "1" || statut === "2";
  const extras = (f.array_options as Record<string, unknown> | undefined) ?? {};
  return {
    id: texte(f.id),
    ref: texte(f.ref),
    idw: texte(extras.options_idw),
    idc: texte(extras.options_idc),
    preparateur: texte(extras.options_prepa),
    emballeur: texte(extras.options_emba),
    refClient: texte(f.ref_client ?? f.ref_customer),
    date: date(f.date ?? f.date_validation),
    statut: STATUTS_FACTURE[statut] ?? statut,
    payee,
    totalHt: nombre(f.total_ht),
    totalTtc: nombre(f.total_ttc),
    resteAPayer: payee ? 0 : nombre(f.remaintopay ?? f.total_ttc),
    clientId: texte(f.socid),
    lignes: versLignes(f.lines),
    pdf: texte(f.last_main_doc) || null,
  };
}

function versProduit(p: Brut): Produit {
  const stock = p.stock_reel ?? p.stock;
  return {
    id: texte(p.id),
    ref: texte(p.ref),
    libelle: texte(p.label),
    prixHt: nombre(p.price),
    tauxTva: nombre(p.tva_tx),
    prixTtc: nombre(p.price_ttc),
    stock: stock === undefined || stock === null || stock === "" ? null : nombre(stock),
  };
}

// ---------------------------------------------------------------------------
// Lectures
// ---------------------------------------------------------------------------

/**
 * Filtre Dolibarr « chaque mot dans au moins un des champs » :
 * « vernis rouge » → (ref ou libellé contient « vernis ») ET (ref ou libellé contient « rouge »).
 */
function filtreMots(recherche: string, champs: string[]): string | null {
  const mots = propre(recherche)
    .split(/\s+/)
    .filter((m) => m.length >= 2)
    .slice(0, 5);
  if (mots.length === 0) return null;
  const parMot = mots.map((m) => "(" + champs.map((c) => `(${c}:like:'%${m}%')`).join(" or ") + ")");
  return parMot.length === 1 ? parMot[0].slice(1, -1) : parMot.join(" and ");
}

/** Clients dont le nom, l'e-mail, le téléphone, le code client, la ville ou le code postal contient chaque mot. */
export async function chercherClients(recherche: string, limite = 10): Promise<Client[]> {
  const email = /[^\s@]+@[^\s@]+\.[^\s@]+/.exec(recherche)?.[0];
  const sqlfilters = email
    ? `(t.email:=:'${propre(email)}')`
    : filtreMots(recherche, ["t.nom", "t.name_alias", "t.email", "t.phone", "t.code_client", "t.town", "t.zip"]);
  if (!sqlfilters) return [];
  if (email) {
    const liste = await lire<Brut[]>("thirdparties", { sqlfilters, limit: limite, sortfield: "t.nom", sortorder: "ASC" });
    return (liste ?? []).map(versClient);
  }
  // Dolibarr cherche « contient » (« Martin » trouve aussi « Martinez ») : on en lit plus,
  // puis on ne garde que les clients dont un mot ressemble à au moins 80 % à chaque mot cherché.
  const liste = await lire<Brut[]>("thirdparties", { sqlfilters, limit: 200, sortfield: "t.nom", sortorder: "ASC" });
  const mots = motsDeRecherche(recherche);
  return (liste ?? [])
    .map(versClient)
    .filter((c) => correspondA80(c, mots))
    .slice(0, limite);
}

const sansAccents = (t: string) =>
  t
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

function motsDeRecherche(recherche: string): string[] {
  return sansAccents(propre(recherche))
    .split(/[\s'’-]+/)
    .filter((m) => m.length >= 2)
    .slice(0, 5);
}

/** Distance d'édition entre deux mots (nombre de lettres à changer, ajouter ou enlever). */
function distance(a: string, b: string): number {
  const ligne = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = ligne[0];
    ligne[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const haut = ligne[j];
      ligne[j] = Math.min(ligne[j] + 1, ligne[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = haut;
    }
  }
  return ligne[b.length];
}

/** Ressemblance entre deux mots, de 0 à 1 (1 = identiques). */
export function ressemblance(a: string, b: string): number {
  if (!a || !b) return 0;
  return 1 - distance(a, b) / Math.max(a.length, b.length);
}

/** Chaque mot cherché doit ressembler à au moins 80 % à un mot du client (nom, e-mail, ville, code client). */
function correspondA80(c: Client, mots: string[]): boolean {
  const motsClient = sansAccents([c.nom, c.email, c.ville, c.codeClient].join(" "))
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const chiffres = [c.telephone, c.codePostal, c.codeClient].join(" ").replace(/[^\d ]/g, "");
  return mots.every((m) =>
    /^\d+$/.test(m)
      ? chiffres.replace(/\s/g, "").includes(m) || chiffres.split(" ").some((x) => x.includes(m))
      : motsClient.some((x) => ressemblance(m, x) >= 0.8),
  );
}

export async function lireClient(id: string): Promise<Client | null> {
  const t = await lire<Brut>(`thirdparties/${encodeURIComponent(id)}`);
  return t ? versClient(t) : null;
}

/** Dernières commandes d'un client. */
export async function commandesDuClient(clientId: string, limite = 5): Promise<Commande[]> {
  const liste = await lire<Brut[]>("orders", {
    thirdparty_ids: clientId,
    sortfield: "t.date_commande",
    sortorder: "DESC",
    limit: limite,
  });
  return (liste ?? []).map(versCommande);
}

/** Dernières factures d'un client, les plus récentes d'abord. */
export async function facturesDuClient(clientId: string, limite = 5): Promise<Facture[]> {
  const liste = await lire<Brut[]>("invoices", {
    thirdparty_ids: clientId,
    sortfield: "t.datef",
    sortorder: "DESC",
    limit: limite,
  });
  return (liste ?? []).map(versFacture);
}

/**
 * Commande par son numéro : référence Dolibarr (CO2412-0001), référence client
 * (souvent le numéro du site, ex. 607061), référence externe ou identifiant.
 */
export async function trouverCommande(numero: string): Promise<Commande | null> {
  const q = propre(numero);
  if (!q) return null;
  const sqlfilters = [`(t.ref:=:'${q}')`, `(t.ref_client:=:'${q}')`, `(t.ref_ext:=:'${q}')`].join(" or ");
  const liste = await lire<Brut[]>("orders", { sqlfilters, limit: 1 });
  const trouvee = liste?.[0];
  if (trouvee) return lireCommande(texte(trouvee.id));
  // Dernier essai : l'identifiant interne de Dolibarr.
  if (/^\d+$/.test(q)) return lireCommande(q).catch(() => null);
  return null;
}

export async function lireCommande(id: string): Promise<Commande | null> {
  const c = await lire<Brut>(`orders/${encodeURIComponent(id)}`);
  return c ? versCommande(c) : null;
}

export async function lireFacture(id: string): Promise<Facture | null> {
  const f = await lire<Brut>(`invoices/${encodeURIComponent(id)}`);
  return f ? versFacture(f) : null;
}

/** Facture par sa référence Dolibarr (FA2412-0001). */
export async function trouverFacture(ref: string): Promise<Facture | null> {
  const q = propre(ref);
  if (!q) return null;
  const liste = await lire<Brut[]>("invoices", { sqlfilters: `(t.ref:=:'${q}')`, limit: 1 });
  const f = liste?.[0];
  return f ? lireFacture(texte(f.id)) : null;
}

/**
 * Factures dont le champ supplémentaire « idw » (Id Commande du site, différent de la référence CO…)
 * vaut exactement cette valeur.
 */
export async function facturesParIdc(idc: string, limite = 10): Promise<Facture[]> {
  const q = propre(idc);
  if (!q) return [];
  const liste = await lire<Brut[]>("invoices", {
    sqlfilters: `(ef.idw:=:'${q}')`,
    sortfield: "t.datef",
    sortorder: "DESC",
    limit: limite,
  });
  return (liste ?? []).map(versFacture);
}

/** Factures liées à une commande (lien Dolibarr, sinon même référence client). */
export async function facturesDeLaCommande(commande: Commande): Promise<Facture[]> {
  if (commande.facturesIds.length > 0) {
    const factures = await Promise.all(commande.facturesIds.map((id) => lireFacture(id)));
    return factures.filter((f): f is Facture => f !== null);
  }
  if (!commande.refClient) return [];
  const q = propre(commande.refClient);
  const liste = await lire<Brut[]>("invoices", { sqlfilters: `(t.ref_client:=:'${q}')`, limit: 5 });
  return (liste ?? []).map(versFacture);
}

/** Produits dont la référence, le libellé ou le code-barres contient chaque mot (« vernis rouge »). */
export async function chercherProduits(recherche: string, limite = 10): Promise<Produit[]> {
  const sqlfilters = filtreMots(recherche, ["t.ref", "t.label", "t.barcode"]);
  if (!sqlfilters) return [];
  const liste = await lire<Brut[]>("products", { sqlfilters, limit: limite, sortfield: "t.label", sortorder: "ASC" });
  return (liste ?? []).map(versProduit);
}

/**
 * Catalogue pour le choix des produits d'une commande : produits en vente, par ordre alphabétique,
 * page par page ; filtrés par la recherche si elle est donnée.
 */
export async function catalogueProduits(
  recherche: string,
  page = 0,
  parPage = 20,
): Promise<{ produits: Produit[]; plus: boolean }> {
  const filtre = recherche.trim() ? filtreMots(recherche, ["t.ref", "t.label", "t.barcode"]) : null;
  if (recherche.trim() && !filtre) return { produits: [], plus: false };
  const liste = await lire<Brut[]>("products", {
    sqlfilters: filtre ? `(t.tosell:=:1) and ${filtre}` : "(t.tosell:=:1)",
    limit: parPage,
    page,
    sortfield: "t.label",
    sortorder: "ASC",
  });
  const produits = (liste ?? []).map(versProduit);
  return { produits, plus: produits.length === parPage };
}

// ---------------------------------------------------------------------------
// Comptages
// ---------------------------------------------------------------------------

/**
 * Nombre d'éléments d'une liste Dolibarr, sans tout télécharger : avec limit=1, la page n
 * contient le n-ième élément (ou 404). On double n jusqu'à dépasser la fin, puis on affine
 * par dichotomie : une trentaine d'appels très courts, même pour 100 000 clients.
 */
async function compter(chemin: string, params: Record<string, string | number | undefined> = {}): Promise<number> {
  const premiere = (await lire<Brut[]>(chemin, { ...params, limit: 1, page: 0, properties: "id" })) ?? [];
  if (premiere.length === 0) return 0;
  // Certaines listes (objets d'une catégorie) ignorent limit et page : elles renvoient tout d'un coup.
  if (premiere.length > 1) return premiere.length;
  const existe = async (rang: number) =>
    ((await lire<Brut[]>(chemin, { ...params, limit: 1, page: rang, properties: "id" })) ?? []).length > 0;
  let bas = 0; // existe
  let haut = 1; // à tester
  while (await existe(haut)) {
    bas = haut;
    haut *= 2;
    if (haut > 10_000_000) return bas + 1;
  }
  while (haut - bas > 1) {
    const milieu = Math.floor((bas + haut) / 2);
    if (await existe(milieu)) bas = milieu;
    else haut = milieu;
  }
  return bas + 1;
}

/** « 2026-09-22 » (date du jour en heure de Paris), pour les filtres Dolibarr sur les dates. */
function jourDolibarr(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(d);
}

/** Filtre « client créé depuis cette date » (champ datec de Dolibarr). */
// Date seule : avec l'heure (« 2026-09-22 00:00:00 »), Dolibarr 19 ignore le filtre.
const filtreDepuis = (depuis: Date) => `(t.datec:>=:'${jourDolibarr(depuis)}')`;

/** Nombre total de clients (mode=1), ou de clients créés depuis une date. */
export async function compterClients(depuis?: Date): Promise<number> {
  return compter("thirdparties", { mode: 1, sqlfilters: depuis ? filtreDepuis(depuis) : undefined });
}

/** Derniers clients créés depuis une date (les plus récents d'abord). */
export async function derniersClients(depuis: Date, limite = 10): Promise<(Client & { creeLe: string | null })[]> {
  const liste = await lire<Brut[]>("thirdparties", {
    mode: 1,
    sqlfilters: filtreDepuis(depuis),
    sortfield: "t.datec",
    sortorder: "DESC",
    limit: limite,
  });
  return (liste ?? []).map((t) => ({ ...versClient(t), creeLe: date(t.date_creation ?? t.datec) }));
}

/** Nombre de commandes (toutes, ou passées depuis une date). */
export async function compterCommandes(depuis?: Date): Promise<number> {
  return compter("orders", { sqlfilters: depuis ? `(t.date_commande:>=:'${jourDolibarr(depuis)}')` : undefined });
}

/** Dernières commandes (depuis une date si elle est donnée), les plus récentes d'abord. */
export async function dernieresCommandes(depuis: Date | undefined, limite = 20): Promise<Commande[]> {
  const liste = await lire<Brut[]>("orders", {
    sqlfilters: depuis ? `(t.date_commande:>=:'${jourDolibarr(depuis)}')` : undefined,
    sortfield: "t.date_commande",
    sortorder: "DESC",
    limit: limite,
  });
  return (liste ?? []).map(versCommande);
}

/** Nombre de factures (toutes, ou datées depuis une date). */
export async function compterFactures(depuis?: Date): Promise<number> {
  return compter("invoices", { sqlfilters: depuis ? `(t.datef:>=:'${jourDolibarr(depuis)}')` : undefined });
}

/** Dernières factures (depuis une date si elle est donnée), les plus récentes d'abord. */
export async function dernieresFactures(depuis: Date | undefined, limite = 20): Promise<Facture[]> {
  const liste = await lire<Brut[]>("invoices", {
    sqlfilters: depuis ? `(t.datef:>=:'${jourDolibarr(depuis)}')` : undefined,
    sortfield: "t.datef",
    sortorder: "DESC",
    limit: limite,
  });
  return (liste ?? []).map(versFacture);
}

/** Noms des clients, par identifiant (pour les listes de commandes et de factures). */
export async function nomsDesClients(ids: string[]): Promise<Record<string, string>> {
  const uniques = [...new Set(ids.filter(Boolean))].slice(0, 50);
  const clients = await Promise.all(uniques.map((id) => lireClient(id).catch(() => null)));
  return Object.fromEntries(clients.filter((c): c is Client => !!c).map((c) => [c.id, c.nom]));
}

/** PDF d'une facture (contenu binaire), à partir de son chemin Dolibarr (last_main_doc). */
export async function pdfFacture(facture: Facture): Promise<{ nom: string; contenu: Buffer } | null> {
  if (!facture.pdf) return null;
  // last_main_doc vaut par exemple « facture/FA2412-0001/FA2412-0001.pdf ».
  const fichier = facture.pdf.replace(/^facture\//, "");
  const doc = await lire<{ filename?: string; content?: string; encoding?: string }>("documents/download", {
    modulepart: "facture",
    original_file: fichier,
  });
  if (!doc?.content) return null;
  return { nom: doc.filename ?? `${facture.ref}.pdf`, contenu: Buffer.from(doc.content, "base64") };
}

// ---------------------------------------------------------------------------
// Création d'un client Colliship et de sa commande
// ---------------------------------------------------------------------------

export interface NouveauClient {
  prenom: string;
  nom: string;
  adresse: string;
  codePostal: string;
  ville: string;
  telephone: string;
  email: string;
}

export interface ModePaiement {
  id: string;
  code: string;
  libelle: string;
}

/** Moyens de paiement actifs du dictionnaire Dolibarr (CB, Dons, Virement…). */
export async function modesPaiement(): Promise<ModePaiement[]> {
  const liste = await lire<Brut[]>("setup/dictionary/payment_types", { limit: 100, active: 1 });
  return (liste ?? []).map((p) => ({ id: texte(p.id), code: texte(p.code), libelle: texte(p.label) }));
}

export async function lireProduit(id: string): Promise<Produit | null> {
  const p = await lire<Brut>(`products/${encodeURIComponent(id)}`);
  return p ? versProduit(p) : null;
}

/** Ce code client est-il déjà pris ? */
async function codeClientPris(code: string): Promise<boolean> {
  const liste = await lire<Brut[]>("thirdparties", { sqlfilters: `(t.code_client:=:'${propre(code)}')`, limit: 1 });
  return (liste ?? []).length > 0;
}

/**
 * Code client Colliship unique : BOU-MMAA-NOM (mois et année de création, 3 premières lettres du nom),
 * par exemple BOU-1226-DUP ; s'il est pris : BOU-1226-DUP2, BOU-1226-DUP3…
 */
export async function codeColliship(nom: string, maintenant = new Date()): Promise<string> {
  const lettres =
    nom
      .normalize("NFD")
      .replace(/[^A-Za-z]/g, "")
      .toUpperCase()
      .slice(0, 3) || "CLI";
  const mmaa = `${String(maintenant.getMonth() + 1).padStart(2, "0")}${String(maintenant.getFullYear()).slice(-2)}`;
  const base = `BOU-${mmaa}-${lettres}`;
  for (let n = 1; n <= 50; n++) {
    const code = n === 1 ? base : `${base}${n}`;
    if (!(await codeClientPris(code))) return code;
  }
  throw new ErreurDolibarr("Impossible de trouver un code client libre.");
}

/** Clients qui ressemblent au nouveau : même e-mail, ou même nom et même code postal. */
export async function clientsSemblables(c: NouveauClient): Promise<Client[]> {
  const trouves = new Map<string, Client>();
  if (c.email) for (const x of await chercherClients(c.email, 5)) trouves.set(x.id, x);
  if (c.nom) {
    for (const x of await chercherClients(c.nom, 30)) {
      if (x.codePostal.replace(/\s/g, "") === c.codePostal.replace(/\s/g, "")) trouves.set(x.id, x);
    }
  }
  return [...trouves.values()].slice(0, 5);
}

/** Crée le client dans Dolibarr et renvoie son identifiant. */
export async function creerClient(c: NouveauClient, codeClient: string, modePaiementId?: string): Promise<string> {
  const id = await ecrire<number | string>("thirdparties", {
    name: `${c.prenom} ${c.nom}`.trim(),
    client: 1,
    code_client: codeClient,
    address: c.adresse,
    zip: c.codePostal,
    town: c.ville,
    country_id: 1,
    phone: c.telephone || undefined,
    email: c.email || undefined,
    mode_reglement_id: modePaiementId,
  });
  return String(id);
}

export interface LigneACommander {
  produit: Produit;
  quantite: number;
}

/** Crée la commande du client puis la valide (elle reçoit alors sa référence CO…). */
export async function creerEtValiderCommande(
  clientId: string,
  lignes: LigneACommander[],
  modePaiementId: string | undefined,
  note: string,
): Promise<Commande> {
  const id = String(
    await ecrire<number | string>("orders", {
      socid: clientId,
      date: Math.floor(Date.now() / 1000),
      mode_reglement_id: modePaiementId,
      note_private: note,
      lines: lignes.map((l) => ({
        fk_product: l.produit.id,
        qty: l.quantite,
        subprice: l.produit.prixHt,
        tva_tx: l.produit.tauxTva,
        product_type: 0,
      })),
    }),
  );
  await ecrire("orders/" + encodeURIComponent(id) + "/validate", { notrigger: 0 });
  const commande = await lireCommande(id);
  if (!commande) throw new ErreurDolibarr("La commande a été créée mais je ne la retrouve pas.");
  return commande;
}
