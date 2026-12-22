import { TEXTE_BOUTON } from "./conseillere";
import { pool } from "./db";
import { IndexFaq, motsCles, normaliser, type EntreeFaq, type Resultat } from "./recherche";

const CONTACT =
  "Notre équipe est joignable au **04 91 84 77 50** (du lundi au vendredi, 9h–17h30) ou via le formulaire du centre d'aide sur elyamaje.com.";

const SEUIL_SUR = 0.6; // au-dessus : on répond directement

// L'index est reconstruit au plus une fois par minute (la FAQ change rarement).
let index: IndexFaq | null = null;
let toutesLesEntrees: EntreeFaq[] = [];
let indexeLe = 0;

async function obtenirIndex(): Promise<IndexFaq> {
  if (!index || Date.now() - indexeLe > 60_000) {
    const { rows } = await pool.query<EntreeFaq>(
      "SELECT section, question, formulations, reponse FROM faq_entries ORDER BY ordre",
    );
    index = new IndexFaq(rows);
    toutesLesEntrees = rows;
    indexeLe = Date.now();
  }
  return index;
}

// ---------------------------------------------------------------------------
// Grands sujets : pour recadrer la cliente quand on ne comprend pas sa demande
// ---------------------------------------------------------------------------

interface Sujet {
  libelle: string; // texte du bouton (envoyé tel quel quand la cliente clique)
  sections: string[]; // début des noms de sections de la FAQ concernées
  mots: string[]; // mots qui désignent ce sujet dans une phrase (« je ne parle pas de la livraison »)
}

const SUJETS: Sujet[] = [
  { libelle: "Nos produits", sections: ["produits", "les bases", "les essentiels", "les gels"], mots: ["produit", "vernis", "gel", "base", "couleur"] },
  { libelle: "Ma commande et le paiement", sections: ["commande"], mots: ["commande", "paiement", "payer", "facture"] },
  { libelle: "La livraison", sections: ["livraison"], mots: ["livraison", "livrer", "livre", "colis", "chronopost"] },
  { libelle: "Un retour ou un remboursement", sections: ["retours"], mots: ["retour", "retourner", "rembours"] },
  { libelle: "Les formations", sections: ["formations"], mots: ["formation", "former", "academie"] },
  { libelle: "Le programme de fidélité", sections: ["programme de fidelite"], mots: ["fidelite", "points", "statut"] },
  { libelle: "Conseils d'utilisation", sections: ["conseils"], mots: ["conseil", "pose", "decolle", "utilisation"] },
  { libelle: "Le matériel (lampe, ponceuse…)", sections: ["materiel"], mots: ["materiel", "lampe", "ponceuse", "embout"] },
  { libelle: "L'application Elyamaje Play", sections: ["application elyamaje play"], mots: ["application", "appli", "play"] },
  { libelle: "Elyamaje (boutique, contact)", sections: ["a propos"], mots: ["boutique", "contact", "adresse", "telephone"] },
  { libelle: "Nos points de vente", sections: ["points de vente"], mots: ["revendeur", "magasin", "point"] },
  { libelle: "Devenir partenaire (collab, revendeur)", sections: ["devenir collaboratrice"], mots: ["partenaire", "collab", "collaboratrice", "revendre"] },
];

const MAX_PAR_SUJET = 12;

/** La cliente a cliqué (ou écrit) un grand sujet : on liste ses questions. */
function reponseSujet(message: string): string | null {
  const n = normaliser(message);
  const sujet = SUJETS.find((s) => normaliser(s.libelle) === n);
  if (!sujet) return null;
  const entrees = toutesLesEntrees.filter((e) => sujet.sections.some((s) => normaliser(e.section).startsWith(s)));
  if (entrees.length === 0) return null;
  return (
    `Voici les questions sur « ${sujet.libelle} » :\n` +
    listeCliquable(entrees.slice(0, MAX_PAR_SUJET).map((entree) => ({ entree, score: 1 }))) +
    "\n\nCliquez sur la question qui vous intéresse, ou écrivez votre question plus précisément."
  );
}

/** Liste cliquable des grands sujets, sans ceux que la cliente vient d'écarter. */
function listeSujets(exclus: Sujet[] = []): string {
  return SUJETS.filter((s) => !exclus.includes(s))
    .map((s) => `▸ ${s.libelle}`)
    .join("\n");
}

const DEMANDE_DE_CADRAGE =
  "Pouvez-vous me préciser ce que vous voulez savoir ? S'agit-il d'un **produit**, d'une **commande**, d'une **livraison**, d'un **retour**… ? Choisissez le sujet :\n";

// ---------------------------------------------------------------------------
// Négations : « je ne parle pas de ça », « ce n'est pas ma question »…
// ---------------------------------------------------------------------------

// Tournures précises seulement : « la couleur ne correspond pas » ou « je n'ai pas reçu »
// sont de vraies questions, pas des rejets.
const REJET =
  /\b(je (ne )?(parle|parlais|demande|demandais|cherche|cherchais) pas (de|du|des|d|la|le|les|l|ca|cela|un|une)|(ce n|c) est pas (ca|cela|ma question|la question|le sujet|de ca|la bonne reponse|ce que je (veux|demande|cherche))|n est pas ma question|rien a voir|(vous n avez|tu n as|t as|vous avez|tu as) (pas|rien) compris|(ca|cela|votre reponse|ta reponse|la reponse) (ne |n )?(repond|correspond) pas|pas la bonne reponse|mauvaise reponse|hors sujet|a cote de la plaque)\b/;
const REJET_COURT = /^(non|nan|nn|non non|pas ca|non pas ca|non c est pas ca|pas du tout|non pas du tout)$/;
const FIN_NEGATIVE = /^non (merci|c est bon|ca ira|ca va|rien|pas besoin|plus rien|c est tout)\b/;

/** Réponse quand la cliente rejette la réponse précédente, ou null si ce n'est pas un rejet. */
function reponseRejet(message: string): { relance?: string; texte?: string } | null {
  const n = normaliser(message);
  if (FIN_NEGATIVE.test(n)) {
    return { texte: "D'accord ! N'hésitez pas si vous avez une autre question, je reste à votre disposition." };
  }
  if (!REJET_COURT.test(n) && !REJET.test(n)) return null;

  // « Je ne parle pas de la livraison mais du retour » : on répond sur la partie après « mais ».
  const apres = message.split(/\b(?:mais|plutôt|plutot)\b/i).slice(1).join(" ").trim();
  if (apres && motsCles(apres).length > 0) return { relance: apres };

  // Sinon on recadre, sans reproposer le sujet que la cliente vient d'écarter.
  const exclus = SUJETS.filter((s) => s.mots.some((m) => n.split(" ").some((mot) => mot.startsWith(m))));
  return {
    texte:
      "D'accord, excusez-moi de ne pas avoir bien compris.\n\n" +
      DEMANDE_DE_CADRAGE +
      listeSujets(exclus),
  };
}

/**
 * Retire les consignes internes destinées à l'agent IA
 * (« → Transmission… », « ⚠ Règle agent… », « *(L'agent consulte…)* »).
 */
export function preparerReponse(reponse: string): string {
  let transmission = false;
  const lignes = reponse.split("\n").filter((ligne) => {
    const l = ligne.trim();
    if (l.startsWith("**→")) {
      transmission = true;
      return false;
    }
    return !(l.startsWith("**⚠") || l.startsWith("*(") || /l'agent/i.test(l));
  });
  let texte = lignes.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (transmission || !texte) texte = (texte ? texte + "\n\n" : "") + CONTACT;
  // Sujet sensible (colis perdu, remboursement…) : on propose aussi une conseillère.
  if (transmission) texte += "\n▸ " + TEXTE_BOUTON;
  return texte;
}

const SALUTATIONS = new Set(["bonjour", "bonsoir", "salut", "hello", "coucou", "hey", "bjr", "slt", "cc"]);
const REMERCIEMENTS = new Set(["merci", "mercii", "thanks", "super", "parfait", "top", "genial", "ok", "daccord", "d accord"]);
const AU_REVOIR = new Set(["au revoir", "bonne journee", "bonne soiree", "a bientot", "bye", "ciao"]);

// Mots sans sujet précis dans un remerciement : « merci pour les informations », « merci c'est clair ».
const MOTS_DE_REMERCIEMENT = new Set(
  motsCles(
    "information informations info infos renseignement renseignements réponse réponses aide explication explications " +
      "précision précisions conseil conseils retour rapidité gentillesse disponibilité patience accueil service " +
      "super top parfait génial cool nickel clair compris tout beaucoup infiniment énormément bien gentil gentille " +
      "journée soirée week-end bonne ok daccord remercie remercier rapide vite",
  ),
);
const MARQUES_DE_MERCI = /\b(merci|mercii|merciii|thanks|thank you|remercie|remercier)\b/;

// Dans un message qui contient « merci », ces tournures montrent une nouvelle demande (« merci de m'envoyer… »).
const DEMANDE_DANS_LE_MERCI =
  /\b(merci de|merci d|je veux|je voudrais|j aimerais|je souhaite|pouvez|pourriez|peux tu|peut on|comment|pourquoi|quand|combien|ou est|ou sont|est ce|mais|par contre|cependant|toujours pas|pas recu|pas encore|probleme|souci|manque|abime|casse|rembours\w*|annul\w*|retour)\b/;
// Merci + un mot de remerciement chaleureux, sans demande : « merci pour le traitement », « merci pour tout »…
const PAROLES_DE_MERCI = /\b(c est gentil|trop gentil|tres gentil|vous etes (top|super|geniale?s?|adorables?)|bon travail|bravo)\b/;

// Accusé de réception (« bien noté », « c'est noté merci », « entendu », « parfait merci »…) :
// le message n'est fait que de ces mots, et contient au moins une vraie marque d'accord.
const ACCUSE_DE_RECEPTION =
  /^((ok|okay|oki|d accord|daccord|oui|tres|bien|c est|cest|je|j ai|jai|note|notee|notes|je note|entendu|compris|recu|recue|parfait|super|top|nickel|impeccable|impec|genial|ca marche|ca roule|merci|mercii|beaucoup|encore|infiniment|a vous|bonne journee|bonne soiree|bonne fin de journee|bon week end|a bientot|au revoir|cordialement|madame|monsieur)\s*)+$/;
const MARQUE_D_ACCORD =
  /\b(note|notee|notes|entendu|compris|bien recu|bien recue|ca marche|ca roule|parfait|nickel|impeccable|impec|genial|super|top|tres bien|merci|mercii)\b/;

/** « Merci pour le traitement », « merci pour votre aide », « bien noté », « c'est gentil »… */
function estRemerciement(message: string): boolean {
  const n = normaliser(message);
  if (message.includes("?") || DEMANDE_DANS_LE_MERCI.test(n)) return false;
  if (ACCUSE_DE_RECEPTION.test(n.trim()) && MARQUE_D_ACCORD.test(n) && n.split(" ").length <= 10) return true;
  if (PAROLES_DE_MERCI.test(n) && n.split(" ").length <= 12) return true;
  if (!MARQUES_DE_MERCI.test(n)) return false;
  // Un remerciement reste court ; au-delà, il cache sans doute une autre question.
  return (
    motsCles(message).every((m) => MOTS_DE_REMERCIEMENT.has(m)) ||
    /^(merci|mercii|merciii|super merci|top merci|parfait merci|ok merci|d accord merci|je vous remercie|merci beaucoup|merci bien)\b/.test(n) && n.split(" ").length <= 12
  );
}

// ---------------------------------------------------------------------------
// Compliments (« c'est excellent ce nouveau service », « vous êtes géniale »…), fautes comprises
// ---------------------------------------------------------------------------

// Mots qui font le compliment (au moins un).
const MOTS_COMPLIMENT = [
  "excellent", "excellente", "excelent", "genial", "geniale", "super", "top", "parfait", "parfaite", "formidable",
  "magnifique", "incroyable", "bravo", "merveilleux", "merveilleuse", "extraordinaire", "fantastique", "efficace",
  "pratique", "utile", "rapide", "cool", "sympa", "chouette", "impressionnant", "impressionnante", "remarquable",
  "felicitations", "felicitation", "adore", "aime", "satisfaite", "satisfait", "ravie", "ravi", "contente", "content",
  "recommande", "meilleur", "meilleure", "agreable", "facile", "simple", "clair", "claire", "gentille", "gentil",
  "adorable", "professionnel", "professionnelle", "nickel", "impeccable", "gg", "wow", "waouh", "woaw", "trop bien",
];
// Mots qui peuvent l'accompagner sans changer le sens.
const MOTS_AUTOUR = [
  "c", "est", "cest", "c etait", "etait", "ce", "cette", "cet", "ces", "le", "la", "les", "l", "un", "une", "des", "de",
  "du", "nouveau", "nouvelle", "service", "chat", "tchat", "assistant", "assistante", "application", "appli", "site",
  "outil", "idee", "initiative", "systeme", "fonctionnalite", "vous", "tu", "etes", "es", "votre", "ton", "vos",
  "equipe", "travail", "reponse", "reponses", "aide", "accueil", "vraiment", "trop", "tres", "tellement", "si",
  "vraiment", "franchement", "carrement", "grave", "juste", "absolument", "bien", "j", "je", "ai", "suis", "a", "au",
  "aux", "pour", "avec", "et", "ca", "cela", "quel", "quelle", "merci", "mercii", "beaucoup", "encore", "elyamaje",
  "bon", "bonne", "beau", "belle", "idee", "bravo", "felicitations", "chapeau", "continuez", "comme", "ca", "ainsi",
  "!", "madame", "monsieur", "mesdames", "bonjour", "bonsoir", "rien", "dire", "vraiment", "super", "me", "m", "plait",
  "plaisir", "fait", "trouve", "y", "en", "tout", "toute", "toutes", "ici", "se", "sa", "son", "joue", "initiative",
];

// Trop courants dans un simple « super merci » pour être un compliment à eux seuls.
const MOTS_FAIBLES = ["super", "top", "parfait", "parfaite", "nickel", "impeccable", "cool", "clair", "claire", "gentil", "gentille"];
const SUJETS_COMPLIMENT = [
  "service", "chat", "tchat", "assistant", "assistante", "application", "appli", "site", "outil", "idee", "initiative",
  "systeme", "fonctionnalite", "vous", "tu", "etes", "equipe", "travail", "accueil", "nouveau", "nouvelle",
];

/** Lettres répétées réduites (« exxcellentt » → « excelent ») pour tolérer les fautes de frappe. */
function sansDoublons(mot: string): string {
  return mot.replace(/(.)\1+/g, "$1");
}

/** Distance d'édition (Levenshtein), limitée aux petits mots. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      // Deux lettres inversées (« exellnet ») comptent pour une seule faute.
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** Le mot ressemble à l'un de ceux de la liste, malgré une ou deux fautes. */
function ressemble(mot: string, liste: string[]): boolean {
  const m = sansDoublons(mot);
  return liste.some((ref) => {
    const r = sansDoublons(ref);
    if (m === r) return true;
    if (m.length < 5 || r.length < 5) return false;
    return distance(m, r) <= (r.length >= 8 ? 2 : 1);
  });
}

const PAS_UN_COMPLIMENT = /\b(pas|ne|n|nul|nulle|mauvais|mauvaise|horrible|decue|decu|deception|dommage|bof|mais|probleme|souci)\b/;
const MOTS_QUESTION = /\b(comment|pourquoi|quand|combien|quel est|quelle est|quels sont|ou est|est ce|pouvez|pourriez|peux tu|je veux|je voudrais|j aimerais)\b/;

/** « C'est excellent ce nouveau service », « vous êtes géniale », « trop bien ce chat »… même avec des fautes. */
export function estCompliment(message: string): boolean {
  if (message.includes("?")) return false;
  const n = normaliser(message).trim();
  if (!n || PAS_UN_COMPLIMENT.test(n) || MOTS_QUESTION.test(n)) return false;
  const mots = n.split(" ").filter(Boolean);
  if (mots.length > 20) return false;
  const texte = " " + mots.join(" ") + " ";
  // « trop bien », « tres bien », « pas mal » ne sont pas des mots seuls.
  const compliment =
    /\b(trop|tres|vraiment|tellement|si) bien\b|\bbien joue\b|\bchapeau\b|\b(bonne|belle|super|excellente) (idee|initiative)\b/.test(texte) ||
    mots.some((m) => ressemble(m, MOTS_COMPLIMENT));
  if (!compliment) return false;
  // « Super merci », « top merci » restent de simples remerciements : il faut un vrai compliment
  // ou un sujet (« ce service », « vous êtes… »).
  const fort = mots.some((m) => ressemble(m, MOTS_COMPLIMENT) && !ressemble(m, MOTS_FAIBLES));
  const sujet = mots.some((m) => SUJETS_COMPLIMENT.includes(m) || ressemble(m, SUJETS_COMPLIMENT));
  if (!fort && !sujet && !/\b(trop|tellement) bien\b|\bbien joue\b|\bchapeau\b|\b(bonne|belle) (idee|initiative)\b/.test(texte)) return false;
  // Tous les autres mots doivent être neutres : sinon la cliente parle d'autre chose (un produit, une commande…).
  return mots.every((m) => ressemble(m, MOTS_COMPLIMENT) || MOTS_AUTOUR.includes(m) || ressemble(m, MOTS_AUTOUR));
}

export const REPONSE_COMPLIMENT =
  "Merci beaucoup, ça me fait très plaisir ! Je suis là pour vous aider : n'hésitez pas si vous avez une question.";

function reponseCourtoisie(message: string): string | null {
  const n = normaliser(message);
  // Compliment sur le service (« c'est excellent ce nouveau service ») : on remercie.
  if (estCompliment(message)) return REPONSE_COMPLIMENT;
  // Remerciement sans nouvelle question (« merci pour les informations ») : on ne cherche pas dans la FAQ.
  if (estRemerciement(message)) {
    return "Avec plaisir ! Au plaisir de vous retrouver chez Elyamaje. N'hésitez pas si vous avez une autre question, je reste à votre disposition.";
  }
  if (AU_REVOIR.has(n) || [...AU_REVOIR].some((f) => n.startsWith(f) && n.length < f.length + 15)) {
    return "Merci pour votre visite et à bientôt chez Elyamaje !";
  }
  const mots = n.split(" ").filter(Boolean);
  if (mots.length === 0) return null;
  // Message composé uniquement de formules de politesse (« bonjour », « merci beaucoup »…)
  if (motsCles(message).length === 0 || mots.every((m) => SALUTATIONS.has(m) || REMERCIEMENTS.has(m) || m === "beaucoup")) {
    if (mots.some((m) => REMERCIEMENTS.has(m))) {
      return "Avec plaisir ! Avez-vous une autre question ?";
    }
    return "Bonjour, je suis l'assistante Elyamaje ! Comment puis-je vous aider ? Vous pouvez me poser vos questions sur nos produits, la livraison, les retours, nos formations, les partenariats, vos commandes, etc.";
  }
  return null;
}

/**
 * Questions proposées au client. Le préfixe « ▸ » rend la ligne cliquable
 * dans le chat (un clic envoie la question).
 */
function listeCliquable(resultats: Resultat[]): string {
  return resultats.map((r) => `▸ ${r.entree.question}`).join("\n");
}

const MAX_PROPOSITIONS = 6;
const SEUIL_SUGGESTION_LIEE = 0.45; // « Sur le même sujet » : seulement les questions vraiment liées

const MAX_QUESTIONS_LIEES = 4;

/** « Autres questions sur « facture » : … » sous une réponse, sans répéter ce qui est déjà affiché. */
function questionsLiees(majeurs: { mot: string; resultats: Resultat[] }[], dejaCitees: Set<EntreeFaq>): string {
  for (const { mot, resultats } of majeurs) {
    const restantes = resultats.filter((r) => !dejaCitees.has(r.entree)).slice(0, MAX_QUESTIONS_LIEES);
    if (restantes.length > 0) return `\n\nAutres questions sur « ${mot} » :\n` + listeCliquable(restantes);
  }
  return "";
}

/** Message court sans phrase construite : « chronopost », « kwik gel », « frais de port ». */
function estMotCle(message: string): boolean {
  const n = normaliser(message);
  const nbMots = n.split(" ").filter(Boolean).length;
  const nbCles = motsCles(message).length;
  return nbCles >= 1 && nbCles <= 2 && nbMots <= 4;
}

function reponseParMotCle(trouves: Resultat[], message: string): string | null {
  if (trouves.length === 0) return null;
  const [premier, second] = trouves;

  // Une seule réponse, ou une réponse nettement plus pertinente : on répond directement.
  const domine = premier.score >= SEUIL_SUR && (!second || premier.score - second.score >= 0.15);
  if (trouves.length === 1 || domine) {
    let texte = preparerReponse(premier.entree.reponse);
    const autres = trouves.slice(1, 4).filter((r) => r.score >= SEUIL_SUGGESTION_LIEE);
    if (autres.length > 0) texte += "\n\nSur le même sujet :\n" + listeCliquable(autres);
    return texte;
  }

  // Plusieurs réponses possibles : on propose les questions.
  const mot = message.trim().replace(/[?!.]+$/, "");
  return (
    `✨ Explorez nos réponses sur « ${mot} » et trouvez en un clic l'information qu'il vous faut :\n` +
    listeCliquable(trouves.slice(0, MAX_PROPOSITIONS)) +
    "\n\nCliquez sur la question qui vous intéresse, ou écrivez-la pour obtenir la réponse."
  );
}

/** Calcule la réponse du mode sans IA pour un message du client. */
export async function repondreSansIa(
  message: string,
  conversationId: string,
  precedents: string[] = [],
): Promise<string> {
  const index = await obtenirIndex();

  // La cliente a choisi un grand sujet dans la liste proposée.
  const sujet = reponseSujet(message);
  if (sujet) return sujet;

  // « Je ne parle pas de ça », « non ce n'est pas ma question »…
  const rejet = reponseRejet(message);
  if (rejet?.relance) return repondreSansIa(rejet.relance, conversationId);
  if (rejet?.texte) return rejet.texte;

  const politesse = reponseCourtoisie(message);
  if (politesse) return politesse;

  // « Qui êtes-vous ? », « donnez-moi des informations sur votre société »… : la présentation d'Elyamaje.
  if (demandePresentation(message)) {
    const presentation = toutesLesEntrees.find((e) => normaliser(e.question) === "qui est elyamaje");
    if (presentation) return preparerReponse(presentation.reponse);
  }

  // Phrase identique à une question ou à une formulation connue (« où est mon colis ») : réponse directe.
  const n = normaliser(message);
  const exacte = toutesLesEntrees.find(
    (e) => normaliser(e.question) === n || e.formulations.split("/").some((f) => normaliser(f) === n),
  );
  if (exacte) return preparerReponse(exacte.reponse);

  // « C'est quoi un VSP ? » : on donne directement le sens, puis les questions sur le VSP.
  const DEFINITION = /\b(c est quoi|c koi|quoi|qu est ce qu|que veut dire|ca veut dire|veut dire|signifie|definition)\b/g;
  if (/\bvsp\b/.test(n) && DEFINITION.test(n) && motsCles(n.replace(DEFINITION, " ")).length <= 1) {
    const surVsp = index.parMotCle("vsp").slice(0, MAX_PROPOSITIONS);
    return (
      "Le **VSP**, c'est le **vernis semi-permanent**." +
      (surVsp.length > 0 ? "\n\nExplorez ces pistes pour trouver votre réponse, merci :\n" + listeCliquable(surVsp) : "")
    );
  }

  const resultats = index.chercherAvecContexte(message, precedents, 3, SEUIL_SUR);
  const [premier, ...autres] = resultats;

  // Mot-clé seul (« chronopost », « scalapay », « hema »…) : on cherche ce mot
  // dans toutes les réponses, sauf si la conversation a donné un sens précis au message.
  const contexteUtilise = premier && premier.entree !== index.chercher(message, 1)[0]?.entree;
  if (!contexteUtilise && estMotCle(message)) {
    const reponse = reponseParMotCle(index.parMotCle(message), message);
    if (reponse) return reponse;
  }

  if (premier && premier.score >= SEUIL_SUR) {
    let texte = preparerReponse(premier.entree.reponse);
    const dejaCitees = new Set<EntreeFaq>([premier.entree]);
    const proches = autres.filter((r) => r.score >= SEUIL_SUR && r.score >= premier.score - 0.08);
    if (proches.length > 0) {
      texte += "\n\nVous cherchiez peut-être aussi :\n" + listeCliquable(proches);
      proches.forEach((r) => dejaCitees.add(r.entree));
    }
    // Mot majeur dans la question (facture, chronopost, ponceuse…) : autres questions sur ce sujet.
    // Seulement dans la même section que la réponse, pour éviter les suggestions hors sujet.
    if (!contexteUtilise) {
      const memeSection = index
        .motsMajeurs(message)
        .map((m) => ({ ...m, resultats: m.resultats.filter((r) => r.entree.section === premier.entree.section) }));
      texte += questionsLiees(memeSection, dejaCitees);
    }
    return texte;
  }

  // Rien de suffisamment proche : on journalise pour compléter la FAQ.
  await pool
    .query("INSERT INTO questions_sans_reponse (conversation_id, question) VALUES ($1, $2)", [
      conversationId,
      message.slice(0, 1000),
    ])
    .catch((e) => console.error("[sans-ia] Journalisation impossible :", e));

  // Pas de réponse exacte, mais la question contient un sujet connu : on propose ses questions.
  const majeurs = index.motsMajeurs(message);
  if (majeurs.length > 0) {
    // Les questions qui contiennent le plus de mots majeurs d'abord (« kwik » ET « gel »).
    const nbSujets = new Map<EntreeFaq, number>();
    for (const m of majeurs) for (const r of m.resultats) nbSujets.set(r.entree, (nbSujets.get(r.entree) ?? 0) + 1);
    const vues = new Set<EntreeFaq>();
    const toutes = majeurs
      .flatMap((m) => m.resultats)
      .sort((a, b) => (nbSujets.get(b.entree)! - nbSujets.get(a.entree)!) || b.score - a.score)
      .filter((r) => !vues.has(r.entree) && vues.add(r.entree));
    return (
      "Explorez ces pistes pour trouver votre réponse, merci :\n" +
      listeCliquable(toutes.slice(0, MAX_PROPOSITIONS)) +
      "\n\nCliquez sur la question qui vous intéresse, ou écrivez-la pour obtenir la réponse."
    );
  }

  // Phrase non comprise ou hors des grands sujets : phrase simple, sans liste de questions.
  return PAS_COMPRIS;
}

const SOCIETE = "(societe|entreprise|marque|boite|boutique|compagnie|maison|structure|enseigne|histoire|activite)";
const PRESENTATION = new RegExp(
  [
    // « Qui êtes-vous », « vous êtes qui », « je veux savoir qui vous êtes », « c'est qui Elyamaje »
    "\\bqui (etes|etes vous|est ce|vous etes|est elyamaje|sont elyamaje)\\b",
    "\\bvous etes qui\\b",
    "\\bqui (vous )?(ete|etez|ettes)\\b",
    "\\b(connaitre|decouvrir|savoir) (votre|ta|l|cette) (histoire|societe|entreprise|marque|activite)\\b",
    "\\bc est qui\\b",
    "\\bqui se cache derriere\\b",
    // « Présentez-vous », « présentation de votre entreprise »
    "\\b(presentez vous|presente toi|presentez votre|presenter votre|presentation de (votre|la|l|cette))\\b",
    // « Donnez-moi les informations sur votre société », « parlez-moi de votre entreprise »
    `\\b(information|informations|info|infos|renseignement|renseignements|en savoir plus|en savoir davantage|savoir plus|parlez moi|parle moi|dites moi|dis moi|raconte|racontez|connaitre|decouvrir|presentation)\\b(\\s+\\S+){0,4}?\\s+(sur|de|d)\\s+((votre|ta|la|cette|l|ton)\\s*${SOCIETE}|vous|elyamaje)\\b`,
    // « C'est quoi votre société », « que fait votre entreprise », « quelle est votre activité »
    "\\b(c est quoi|qu est ce que|que fait|que font|que faites vous|vous faites quoi|vous faites dans quoi|quel est|quelle est)\\s+(votre|ta|la|cette|l)\\s*(societe|entreprise|marque|boite|compagnie|activite|metier|domaine)\\b",
    "\\bvotre (societe|entreprise|marque|boite|compagnie) (fait|c est) (quoi|qui)\\b",
  ].join("|"),
);
// Une question précise sur un service ou une commande garde sa propre réponse.
const PAS_LA_PRESENTATION =
  /\b(play|academie|formation|formations|fidelite|lab|produit|produits|commande|colis|livraison|rembours\w*|retour|paiement|facture|adresse|situe|situes|horaire|horaires|telephone|contact|reseaux|instagram|facebook|tiktok|prix|tarif|vsp|vernis|gel|lampe|code|ou|compte|site)\b/;

/** « Qui êtes-vous ? », « je veux savoir qui vous êtes », « donnez-moi les informations sur votre société »… */
export function demandePresentation(message: string): boolean {
  const n = normaliser(message);
  if (PAS_LA_PRESENTATION.test(n)) return false;
  return PRESENTATION.test(n);
}

export const PAS_COMPRIS =
  "Désolée, je n'ai pas compris. Veuillez nous contacter au **04 91 84 77 50**, ou voulez-vous que je vous mette en relation avec une conseillère directement ?";

/** Réponse où l'assistante n'a pas trouvé (sert à proposer une conseillère après 2 échecs). */
export function estReponseEchec(texte: string): boolean {
  return (
    texte === PAS_COMPRIS ||
    texte.startsWith("D'accord, excusez-moi de ne pas avoir bien compris") ||
    texte.startsWith("Je ne suis pas certaine d'avoir bien compris")
  );
}
