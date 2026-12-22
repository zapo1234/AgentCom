/**
 * Création d'un client Colliship et de sa commande depuis le chat Dolibarr, sans IA :
 * lecture des infos client dans le texte de la conseillère (sur plusieurs lignes « Nom : … »
 * ou tout sur une ligne), puis liste de ce qui manque.
 */

export interface ProduitDemande {
  quantite: number;
  recherche: string;
}

export interface Brouillon {
  prenom: string;
  nom: string;
  adresse: string;
  codePostal: string;
  ville: string;
  telephone: string;
  email: string;
  /** Code du moyen de paiement Dolibarr (DONS par défaut). */
  paiement: string;
  produits: ProduitDemande[];
}

export const BROUILLON_VIDE: Brouillon = {
  prenom: "",
  nom: "",
  adresse: "",
  codePostal: "",
  ville: "",
  telephone: "",
  email: "",
  paiement: "DONS",
  produits: [],
};

type Champ = "prenom" | "nom" | "adresse" | "codePostal" | "ville" | "telephone" | "email" | "paiement" | "produits";

export const OBLIGATOIRES: { champ: keyof Brouillon; libelle: string }[] = [
  { champ: "prenom", libelle: "le prénom" },
  { champ: "nom", libelle: "le nom" },
  { champ: "adresse", libelle: "l'adresse (numéro et rue)" },
  { champ: "codePostal", libelle: "le code postal" },
  { champ: "ville", libelle: "la ville" },
];

export function manquants(b: Brouillon): string[] {
  return OBLIGATOIRES.filter((o) => !String(b[o.champ]).trim()).map((o) => o.libelle);
}

/** Minuscules sans accents, même longueur que le texte d'origine (pour garder les positions). */
function aplatir(texte: string): string {
  return Array.from(texte, (c) => (c.normalize("NFD")[0] ?? c).toLowerCase()).join("");
}

/** « créer client colliship », « je veux créer un nouveau client voici ses infos »… */
export const DEMANDE_CREATION =
  /\b(?:je\s+(?:veux|voudrais|souhaite|vais)\s+)?(?:cree[rz]?|creation|ajoute[rz]?|nouveau|nouvelle|enregistre[rz]?|faire|passer|saisir)\b(?:\s+(?:d['’]|de|un|une|le|la|les|nouveau|nouvelle|client|cliente|colliship|coliship|collissimo|commande|co|et|avec|sa|son|pour|compte|fiche)\b)*/;

const MOTS_INTRO =
  /\b(?:voici|voila|ses|ces|les|leurs?|infos?|informations?|coordonnees|donnees|details?|suivantes?|client|cliente|colliship|coliship|commande|merci|svp|stp|s il vous plait|bonjour)\b/g;

const LIBELLES: { re: RegExp; champ: Champ }[] = [
  { re: /prenom/, champ: "prenom" },
  { re: /nom(?: de famille)?/, champ: "nom" },
  { re: /adresse(?: postale)?|addresse|adr|rue/, champ: "adresse" },
  { re: /code postal|code postale|cp/, champ: "codePostal" },
  { re: /ville|commune|localite/, champ: "ville" },
  { re: /telephone|tel|tél|portable|mobile|numero de telephone|num(?:ero)? tel/, champ: "telephone" },
  { re: /e-?mail|mail|courriel|adresse mail/, champ: "email" },
  { re: /(?:moyen|mode) de (?:paiement|reglement)|paiement|reglement|payement/, champ: "paiement" },
  { re: /produits?|articles?|panier|commande/, champ: "produits" },
];

// Un libellé est reconnu s'il est en début de ligne / après une virgule, ou suivi de « : ».
const LIBELLE =
  /(?<![\p{L}\p{N}])(moyen de paiement|mode de paiement|moyen de reglement|mode de reglement|code postale?|nom de famille|adresse mail|adresse postale|numero de telephone|prenom|nom|adresse|addresse|cp|ville|commune|telephone|tel|portable|mobile|e-?mail|mail|courriel|paiement|reglement|produits?|articles?|panier)(?![\p{L}\p{N}])\s*(?::|=|-(?=\s))?/gu;

const EMAIL = /[^\s@:,;]+@[^\s@,;]+\.[a-z]{2,}/i;
const TELEPHONE = /(?:\+33\s?|0033\s?|\b0)[1-9](?:[\s.-]?\d{2}){4}\b/;
const CODE_POSTAL = /(?<!\d)(?:\d{5}|\d{2}\s\d{3})(?!\d)/;
const RUE =
  /\b\d{1,4}\s*(?:bis|ter|b)?\s*,?\s*(?:rue|r\.|avenue|av\.?|bd|boulevard|bld|chemin|ch\.?|allee|place|pl\.?|impasse|imp\.?|route|rte|quai|cours|lieu[- ]dit|lotissement|lot\.?|residence|res\.?|square|voie|chaussee|passage|hameau|faubourg|fg|cite|domaine|parc|montee|traverse|clos|sentier|esplanade|promenade|rond[- ]point|zone|za|zi|zac)\b/;

const PAIEMENTS: { re: RegExp; code: string }[] = [
  { re: /\bdons?\b|\bgratuit|\bofferte?s?\b|\bcadeau\b/, code: "DONS" },
  { re: /\bcb\b|carte bancaire|carte bleue|\bcarte\b/, code: "CB" },
  { re: /virement|\bvir\b/, code: "VIR" },
  { re: /cheque|\bchq\b/, code: "CHQ" },
  { re: /especes|liquide|cash/, code: "LIQ" },
  { re: /prelevement/, code: "PRE" },
  { re: /payplug ?4x|4 ?fois/, code: "PayPX4" },
  { re: /payplug/, code: "PAYP" },
  { re: /\bsav\b/, code: "SAV" },
];

function codePaiement(texte: string): string {
  const a = aplatir(texte);
  return PAIEMENTS.find((p) => p.re.test(a))?.code ?? "";
}

const nettoyer = (t: string) => t.replace(/\s+/g, " ").replace(/^[\s,;:.\-–]+|[\s,;:.\-–]+$/g, "").trim();
const majuscule = (t: string) =>
  t.toLowerCase().replace(/(^|[\s'’-])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase());

/** « 2 x vernis rouge, 1 lampe UV » → [{2, vernis rouge}, {1, lampe UV}] */
export function lireProduits(texte: string): ProduitDemande[] {
  const morceaux = texte
    .split(/[\n,;•]|\s-\s|^-\s|\s\+\s|\bet\b(?=\s+\d)/m)
    .flatMap((m) => m.split(/\s(?=\d{1,3}\s*(?:x|×|\*|fois|ex\.?|exemplaires?)?\s+\p{L})/u))
    .map((m) => nettoyer(m.replace(/^\s*-\s*/, "")))
    .filter(Boolean);
  const produits: ProduitDemande[] = [];
  for (const m of morceaux) {
    const avant = /^(\d{1,3})\s*(?:x|×|\*|fois|ex\.?|exemplaires?)?\s+(.+)$/iu.exec(m);
    const apres = /^(.+?)\s*(?:x|×|\*)\s*(\d{1,3})$/iu.exec(m);
    const quantite = avant ? Number(avant[1]) : apres ? Number(apres[2]) : 1;
    const recherche = nettoyer(avant ? avant[2] : apres ? apres[1] : m);
    if (recherche.length >= 2 && quantite > 0) produits.push({ quantite: Math.min(quantite, 999), recherche: recherche.slice(0, 60) });
  }
  return produits.slice(0, 30);
}

function decouperPrenomNom(texte: string): { prenom: string; nom: string } {
  const mots = nettoyer(texte)
    .split(" ")
    .filter((m) => !/^(mme|mr|m\.|madame|monsieur|mlle|mademoiselle)$/i.test(m));
  if (mots.length === 0) return { prenom: "", nom: "" };
  if (mots.length === 1) return { prenom: "", nom: majuscule(mots[0]) };
  // Un mot tout en MAJUSCULES est le nom de famille (« DUPONT Julie »).
  const enMajuscules = mots.findIndex((m) => m.length > 1 && m === m.toUpperCase() && /\p{L}/u.test(m));
  if (enMajuscules === 0 && mots.slice(1).some((m) => m !== m.toUpperCase())) {
    return { prenom: majuscule(mots.slice(1).join(" ")), nom: majuscule(mots[0]) };
  }
  return { prenom: majuscule(mots[0]), nom: majuscule(mots.slice(1).join(" ")) };
}

/** Coupe « 12 rue des Lilas 13001 Marseille » en adresse, code postal et ville. */
function lireAdresse(texte: string, r: Partial<Brouillon>) {
  const cp = CODE_POSTAL.exec(texte);
  if (cp) {
    r.codePostal = cp[0].replace(/\s/g, "");
    const avant = nettoyer(texte.slice(0, cp.index));
    const apres = nettoyer(texte.slice(cp.index + cp[0].length));
    if (avant) r.adresse = avant;
    if (apres) r.ville = majuscule(apres.split(/\s+(?=\d)/)[0]);
  } else if (texte.trim()) {
    r.adresse = nettoyer(texte);
  }
}

/**
 * Lit les infos du client dans un message.
 * - « Nom : Dupont », « Prénom : Julie »… (une info par ligne, ou à la suite) ;
 * - ou tout sur une ligne : « Julie Dupont 12 rue des Lilas 13001 Marseille 0612345678 dons 2 vernis rouge ».
 */
export function lireInfos(message: string): Partial<Brouillon> {
  const r: Partial<Brouillon> = {};
  let texte = message.replace(/\r/g, "");

  const email = EMAIL.exec(texte);
  if (email) {
    r.email = email[0].toLowerCase();
    texte = texte.replace(email[0], " ");
  }
  const tel = TELEPHONE.exec(texte);
  if (tel) {
    r.telephone = tel[0].replace(/[\s.-]/g, "");
    texte = texte.replace(tel[0], " ");
  }

  const plat = aplatir(texte);
  const libelles = [...plat.matchAll(LIBELLE)];
  // Mode « libellés » : au moins deux libellés (« nom Dupont prénom Julie »), ou un libellé suivi de « : ».
  if (libelles.length >= 2 || libelles.some((l) => /[:=]\s*$/.test(l[0]))) {
    // Texte avec libellés : chaque libellé prend le texte jusqu'au libellé suivant.
    const debut = libelles[0].index ?? 0;
    const intro = texte.slice(0, debut);
    for (let i = 0; i < libelles.length; i++) {
      const l = libelles[i];
      const champ = LIBELLES.find((x) => new RegExp(`^(?:${x.re.source})$`).test(l[1]))?.champ;
      const fin = i + 1 < libelles.length ? (libelles[i + 1].index ?? texte.length) : texte.length;
      const valeur = nettoyer(texte.slice((l.index ?? 0) + l[0].length, fin));
      if (!champ || !valeur) continue;
      if (champ === "produits") r.produits = [...(r.produits ?? []), ...lireProduits(texte.slice((l.index ?? 0) + l[0].length, fin))];
      else if (champ === "paiement") {
        r.paiement = codePaiement(valeur) || r.paiement;
        // « paiement dons 2 vernis rouge » : les produits peuvent suivre le paiement.
        const suite = /\s(\d{1,3}\s*(?:x|×|\*)?\s*\p{L}.*)$/su.exec(valeur);
        if (suite) r.produits = [...(r.produits ?? []), ...lireProduits(suite[1])];
      }
      else if (champ === "adresse") {
        const sous: Partial<Brouillon> = {};
        lireAdresse(valeur, sous);
        Object.assign(r, sous);
      } else if (champ === "codePostal") {
        const cp = CODE_POSTAL.exec(valeur);
        if (cp) {
          r.codePostal = cp[0].replace(/\s/g, "");
          const reste = nettoyer(valeur.slice(cp.index + cp[0].length));
          if (reste && !r.ville) r.ville = majuscule(reste);
        }
      } else if (champ === "prenom" || champ === "nom" || champ === "ville") r[champ] = majuscule(valeur);
      else if (champ === "email" && EMAIL.test(valeur)) r.email = valeur.toLowerCase();
      else if (champ === "telephone") r.telephone = valeur.replace(/[\s.-]/g, "");
    }
    // Avant le premier libellé : « créer client colliship Julie Dupont, Adresse : … »
    const reste = nettoyer(aplatirIntro(intro));
    if (reste && !r.prenom && !r.nom) Object.assign(r, decouperPrenomNom(reste));
    return r;
  }

  // Tout sur une ligne, sans libellé.
  texte = aplatirIntro(texte);
  // Paiement : « paiement dons », « en dons », « dons »
  const pa = /\b(?:paiement|reglement|payement)?\s*(?:en|par)?\s*(dons?|cb|carte bancaire|virement|cheque|chèque|especes|espèces|liquide|cash|payplug)\b/i.exec(texte);
  if (pa) {
    r.paiement = codePaiement(pa[1]);
    texte = texte.slice(0, pa.index) + " " + texte.slice(pa.index + pa[0].length);
  }
  const cp = CODE_POSTAL.exec(texte);
  const rue = RUE.exec(aplatir(texte));
  let avantAdresse = texte;
  if (cp) {
    r.codePostal = cp[0].replace(/\s/g, "");
    const debutAdresse = rue && rue.index < cp.index ? rue.index : -1;
    if (debutAdresse >= 0) {
      r.adresse = nettoyer(texte.slice(debutAdresse, cp.index));
      avantAdresse = texte.slice(0, debutAdresse);
    } else {
      // Pas de mot « rue » : l'adresse commence au premier numéro avant le code postal.
      const num = /\b\d{1,4}\b/.exec(texte.slice(0, cp.index));
      if (num) {
        r.adresse = nettoyer(texte.slice(num.index, cp.index));
        avantAdresse = texte.slice(0, num.index);
      } else avantAdresse = texte.slice(0, cp.index);
    }
    // Ville : les mots après le code postal, jusqu'à une quantité de produit ou un mot-clé.
    const apres = texte.slice(cp.index + cp[0].length);
    const fin = /\s(?=\d{1,3}\s*(?:x|×|\*)?\s*\p{L})|\bproduits?\b|\barticles?\b/iu.exec(apres);
    const ville = nettoyer(fin ? apres.slice(0, fin.index) : apres);
    if (ville) r.ville = majuscule(ville);
    const produits = fin ? lireProduits(apres.slice(fin.index).replace(/^\s*(produits?|articles?)\s*:?/i, " ")) : [];
    if (produits.length) r.produits = produits;
  } else if (rue) {
    r.adresse = nettoyer(texte.slice(rue.index));
    avantAdresse = texte.slice(0, rue.index);
  }
  const noms = nettoyer(avantAdresse);
  if (noms && noms.split(" ").length <= 4 && !/\d/.test(noms)) Object.assign(r, decouperPrenomNom(noms));
  return r;
}

/** Retire « créer client colliship », « voici ses infos »… du début du message. */
function aplatirIntro(texte: string): string {
  const plat = aplatir(texte);
  const d = DEMANDE_CREATION.exec(plat);
  let t = texte;
  if (d && d.index < 40) t = " ".repeat(d.index + d[0].length) + texte.slice(d.index + d[0].length);
  // Mots d'introduction restants, remplacés par des espaces (positions gardées).
  const p = aplatir(t);
  let sortie = "";
  let dernier = 0;
  for (const m of p.matchAll(MOTS_INTRO)) {
    sortie += t.slice(dernier, m.index) + " ".repeat(m[0].length);
    dernier = (m.index ?? 0) + m[0].length;
  }
  return (sortie + t.slice(dernier)).replace(/^[\s:,;.-]+/, " ");
}

/**
 * Complète le brouillon avec la réponse de la conseillère. Une réponse sans libellé
 * alors qu'il ne manque qu'une info (« Marseille ») va dans cette info.
 */
export function completer(b: Brouillon, message: string): Brouillon {
  const manque = OBLIGATOIRES.filter((o) => !String(b[o.champ]).trim());
  const lu = lireInfos(message);
  const aLibelle = [...aplatir(message).matchAll(LIBELLE)].length > 0;
  const suivant: Brouillon = { ...b };
  if (!aLibelle && manque.length === 1 && !lu[manque[0].champ]) {
    const champ = manque[0].champ;
    const valeur = nettoyer(message);
    if (champ === "codePostal") {
      const cp = CODE_POSTAL.exec(valeur);
      if (cp) suivant.codePostal = cp[0].replace(/\s/g, "");
    } else if (valeur && valeur.length <= 120) {
      (suivant as unknown as Record<string, string>)[champ] = champ === "adresse" ? valeur : majuscule(valeur);
    }
    return suivant;
  }
  for (const [k, v] of Object.entries(lu) as [keyof Brouillon, Brouillon[keyof Brouillon]][]) {
    if (k === "produits") suivant.produits = [...b.produits, ...(v as ProduitDemande[])].slice(0, 30);
    // Sans libellé, on ne remplace pas une info déjà donnée (sauf le paiement).
    else if (v && (aLibelle || k === "paiement" || !String(b[k]).trim())) {
      (suivant as unknown as Record<string, unknown>)[k] = v;
    }
  }
  return suivant;
}
