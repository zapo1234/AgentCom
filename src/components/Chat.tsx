"use client";

import { Fragment, useEffect, useRef, useState } from "react";

interface Message {
  role: "user" | "assistant";
  texte: string;
}

const CLE_STOCKAGE = "elyamaje-conversation";

const SUGGESTIONS = [
  "Quels sont vos délais de livraison ?",
  "Où êtes-vous situés ?",
  "Je voudrais me former à l'onglerie",
  "Puis-je retourner un produit ?",
  "Il manque un produit dans ma commande",
  "Je me suis trompée d'adresse",
  "Je n'ai pas reçu mon numéro de suivi",
  "Puis-je payer en plusieurs fois ?",
  "Mon paiement a échoué",
  "Où trouver ma facture ?",
];

const ACCUEIL =
  "Bonjour et bienvenue chez Elyamaje ! Je suis votre conseillère en ligne. Posez-moi vos questions sur nos produits, la livraison, les retours, nos formations, les partenariats, vos commandes, etc.";

function nouvelId(): string {
  return crypto.randomUUID();
}

function lireId(): string | null {
  try {
    return localStorage.getItem(CLE_STOCKAGE);
  } catch {
    return null;
  }
}

function ecrireId(id: string) {
  try {
    localStorage.setItem(CLE_STOCKAGE, id);
  } catch {
    /* stockage indisponible : la conversation ne sera simplement pas restaurée */
  }
}

/**
 * Affiche le texte avec retours à la ligne et **gras**, sans HTML brut.
 * Les lignes « ▸ question » deviennent des questions cliquables.
 */
/** Ligne « [Texte](https://….elyamaje.com/…) » : bouton qui ouvre la page dans un nouvel onglet. */
function lienBouton(ligne: string): { texte: string; url: string } | null {
  const m = ligne.trim().match(/^\[([^\]]+)\]\((https:\/\/[^)\s]+)\)$/);
  if (!m) return null;
  try {
    const hote = new URL(m[2]).hostname;
    // Uniquement les sites Elyamaje : aucun lien externe ne peut être injecté dans le chat.
    if (hote !== "elyamaje.com" && !hote.endsWith(".elyamaje.com")) return null;
  } catch {
    return null;
  }
  return { texte: m[1], url: m[2] };
}

interface Page {
  texte: string;
  url: string;
}

function TexteMisEnForme({
  texte,
  onChoisir,
  onOuvrir,
}: {
  texte: string;
  onChoisir?: (q: string) => void;
  onOuvrir?: (page: Page) => void;
}) {
  const lignes = texte.split("\n");
  return (
    <>
      {lignes.map((ligne, i) => {
        const lien = onOuvrir ? lienBouton(ligne) : null;
        return (
        <Fragment key={i}>
          {lien ? (
            <button type="button" className="bouton-lien" onClick={() => onOuvrir?.(lien)}>
              {lien.texte}
            </button>
          ) : null}
          {lien ? (
            i < lignes.length - 1 && <br />
          ) :onChoisir && ligne.startsWith("▸ ") ? (
            <button type="button" className="question-cliquable" onClick={() => onChoisir(ligne.slice(2).trim())}>
              {ligne.slice(2).trim()}
            </button>
          ) : (
            <>
              {ligne.split(/(\*\*[^*]+\*\*)/g).map((morceau, j) =>
                morceau.startsWith("**") && morceau.endsWith("**") && morceau.length > 4 ? (
                  <strong key={j}>{morceau.slice(2, -2)}</strong>
                ) : (
                  <Fragment key={j}>{morceau}</Fragment>
                ),
              )}
              {i < lignes.length - 1 && <br />}
            </>
          )}
        </Fragment>
        );
      })}
    </>
  );
}

// ---------------------------------------------------------------------------
// Carte de suivi de commande : « [[suivi:etat]] » en tête du message
// ---------------------------------------------------------------------------

type EtatCarte = "recue" | "preparee" | "expediee" | "introuvable" | "erreur";

const CARTES: Record<EtatCarte, { titre: string; ton: "bleu" | "vert" | "rouge"; etape: number }> = {
  recue: { titre: "Commande reçue", ton: "bleu", etape: 1 },
  preparee: { titre: "Commande préparée", ton: "bleu", etape: 2 },
  expediee: { titre: "Commande expédiée", ton: "vert", etape: 3 },
  introuvable: { titre: "Commande introuvable", ton: "rouge", etape: 0 },
  erreur: { titre: "Suivi indisponible", ton: "rouge", etape: 0 },
};

const ETAPES = ["Reçue", "Préparée", "Expédiée"];

/** Icônes dessinées en SVG (aucune image externe). */
function IconeSuivi({ etat }: { etat: EtatCarte }) {
  const commun = {
    width: 22,
    height: 22,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (etat) {
    case "recue": // presse-papiers coché
      return (
        <svg {...commun}>
          <rect x="6" y="4" width="12" height="17" rx="2" />
          <path d="M9 4.5V3h6v1.5" />
          <path d="m9 13 2 2 4-4" />
        </svg>
      );
    case "preparee": // carton
      return (
        <svg {...commun}>
          <path d="M21 8 12 3 3 8v8l9 5 9-5V8Z" />
          <path d="M3 8l9 5 9-5" />
          <path d="M12 13v8" />
          <path d="m7.5 5.5 9 5" />
        </svg>
      );
    case "expediee": // camion
      return (
        <svg {...commun}>
          <path d="M3 6h11v10H3z" />
          <path d="M14 10h4l3 3v3h-7" />
          <circle cx="7" cy="17.5" r="1.8" />
          <circle cx="17" cy="17.5" r="1.8" />
        </svg>
      );
    case "introuvable": // loupe barrée
      return (
        <svg {...commun}>
          <circle cx="11" cy="11" r="6.5" />
          <path d="m20 20-4.2-4.2" />
          <path d="m8.5 8.5 5 5M13.5 8.5l-5 5" />
        </svg>
      );
    case "erreur": // triangle d'alerte
      return (
        <svg {...commun}>
          <path d="M12 3 2 20h20L12 3Z" />
          <path d="M12 10v4" />
          <path d="M12 17h.01" />
        </svg>
      );
  }
}

function CarteSuivi({ etat, texte }: { etat: EtatCarte; texte: string }) {
  const { titre, ton, etape } = CARTES[etat];
  return (
    <div className={`carte-suivi carte-${ton}`} role="status">
      <div className="carte-suivi-tete">
        <span className="carte-suivi-icone">
          <IconeSuivi etat={etat} />
        </span>
        <strong className="carte-suivi-titre">{titre}</strong>
      </div>
      <div className="carte-suivi-texte">
        <TexteMisEnForme texte={texte} />
      </div>
      {etape > 0 && (
        <ol className="carte-suivi-etapes" aria-label={`Étape ${etape} sur 3`}>
          {ETAPES.map((nom, i) => (
            <li key={nom} className={i < etape ? "faite" : undefined} aria-current={i === etape - 1 ? "step" : undefined}>
              <span className="point" />
              {nom}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** Sépare « [[suivi:etat]] » + premier paragraphe (la carte) du reste du message. */
function lireCarte(texte: string): { etat: EtatCarte; carte: string; suite: string } | null {
  const m = texte.match(/^\[\[suivi:(recue|preparee|expediee|introuvable|erreur)\]\]\n?/);
  if (!m) return null;
  const reste = texte.slice(m[0].length);
  const coupure = reste.indexOf("\n\n");
  return {
    etat: m[1] as EtatCarte,
    carte: coupure === -1 ? reste : reste.slice(0, coupure),
    suite: coupure === -1 ? "" : reste.slice(coupure + 2),
  };
}

/** « [[produits:motif:numero]] » + une phrase + une ligne « - » par produit. */
function lireProduits(texte: string): { motif: string; numero: string; intro: string; produits: string[] } | null {
  const m = texte.match(/^\[\[produits:(manquant|endommage):([^\]]+)\]\]\n?/);
  if (!m) return null;
  const lignes = texte.slice(m[0].length).split("\n");
  return {
    motif: m[1],
    numero: m[2],
    intro: lignes.filter((l) => !l.startsWith("- ")).join("\n"),
    produits: lignes.filter((l) => l.startsWith("- ")).map((l) => l.slice(2)),
  };
}

const AUTRE_PRODUIT = "Un autre produit (je le préciserai à la conseillère)";

// ---------------------------------------------------------------------------
// Demande de remboursement : photos des produits + preuve d'envoi du retour
// ---------------------------------------------------------------------------

interface PieceEnvoyee {
  id: number;
  type: "photo" | "preuve";
  nom: string;
}

const ZONES = [
  {
    type: "photo" as const,
    titre: "Photos des produits",
    aide: "Les produits que vous nous renvoyez",
    accepte: "image/jpeg,image/png,image/webp,image/heic,image/heif",
  },
  {
    type: "preuve" as const,
    titre: "Preuve d'envoi du retour",
    aide: "Récépissé de dépôt ou bordereau La Poste (photo ou PDF)",
    accepte: "image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf",
  },
];

function IconeZone({ type }: { type: "photo" | "preuve" }) {
  const props = {
    viewBox: "0 0 24 24",
    width: 20,
    height: 20,
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  return type === "photo" ? (
    <svg {...props}>
      <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
      <circle cx="12" cy="13" r="3.5" />
    </svg>
  ) : (
    <svg {...props}>
      <path d="M6 3h9l4 4v14H6z" />
      <path d="M14 3v5h5" />
      <path d="M9 13h7M9 17h5" />
    </svg>
  );
}

/** « [[remboursement:numero]] » + texte. */
function lireRemboursement(texte: string): { numero: string; texte: string } | null {
  const m = texte.match(/^\[\[remboursement:([^\]]+)\]\]\n?/);
  return m ? { numero: m[1], texte: texte.slice(m[0].length) } : null;
}

function CarteRemboursement({
  numero,
  texte,
  conversationId,
  actif,
  onValider,
}: {
  numero: string;
  texte: string;
  conversationId: string | null;
  actif: boolean;
  onValider: (texte: string) => void;
}) {
  const [pieces, setPieces] = useState<PieceEnvoyee[]>([]);
  const [envoi, setEnvoi] = useState<"photo" | "preuve" | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [suivi, setSuivi] = useState("");

  // Reprend les fichiers déjà envoyés (page rechargée).
  useEffect(() => {
    if (!conversationId) return;
    fetch(`/api/chat/fichiers?conversationId=${encodeURIComponent(conversationId)}`)
      .then((r) => (r.ok ? r.json() : { pieces: [] }))
      .then((d: { pieces: PieceEnvoyee[] }) => setPieces(d.pieces ?? []))
      .catch(() => {});
  }, [conversationId]);

  async function envoyerFichiers(type: "photo" | "preuve", fichiers: FileList | null) {
    if (!fichiers || !conversationId) return;
    setErreur(null);
    setEnvoi(type);
    for (const fichier of Array.from(fichiers)) {
      const form = new FormData();
      form.append("conversationId", conversationId);
      form.append("type", type);
      form.append("fichier", fichier);
      try {
        const r = await fetch("/api/chat/fichiers", { method: "POST", body: form });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) {
          setErreur(`${fichier.name} : ${d.erreur ?? "envoi impossible."}`);
          break;
        }
        setPieces((p) => [...p, d.piece]);
      } catch {
        setErreur("Envoi impossible, vérifiez votre connexion.");
        break;
      }
    }
    setEnvoi(null);
  }

  async function retirer(id: number) {
    if (!conversationId) return;
    await fetch(`/api/chat/fichiers?conversationId=${encodeURIComponent(conversationId)}&id=${id}`, {
      method: "DELETE",
    }).catch(() => {});
    setPieces((p) => p.filter((x) => x.id !== id));
  }

  const photos = pieces.filter((p) => p.type === "photo").length;
  const preuves = pieces.filter((p) => p.type === "preuve").length;
  const pret = photos > 0 && preuves > 0 && !envoi;

  function valider() {
    if (!pret) return;
    const numeroSuivi = suivi.trim().replace(/\s+/g, " ").slice(0, 40);
    onValider(
      `Je demande le remboursement de ma commande n° ${numero}. ` +
        `J'ai joint ${photos} photo${photos > 1 ? "s" : ""} des produits et la preuve d'envoi du retour.` +
        (numeroSuivi ? ` Numéro de suivi du retour : ${numeroSuivi}.` : ""),
    );
  }

  return (
    <div className="carte-suivi carte-bleu carte-produits carte-remboursement">
      <div className="carte-suivi-texte">
        <TexteMisEnForme texte={texte} />
      </div>
      {ZONES.map((z) => {
        const liste = pieces.filter((p) => p.type === z.type);
        return (
          <div key={z.type} className={`zone-envoi${liste.length > 0 ? " zone-remplie" : ""}`}>
            <label className={`zone-envoi-bouton${!actif ? " inactif" : ""}`}>
              <span className="zone-envoi-icone">
                <IconeZone type={z.type} />
              </span>
              <span className="zone-envoi-texte">
                <strong>
                  {z.titre} {liste.length > 0 && "✓"}
                </strong>
                <small>{envoi === z.type ? "Envoi en cours…" : z.aide}</small>
              </span>
              {actif && <span className="zone-envoi-plus">+ Ajouter</span>}
              <input
                type="file"
                accept={z.accepte}
                multiple={z.type === "photo"}
                disabled={!actif || envoi !== null}
                onChange={(e) => {
                  envoyerFichiers(z.type, e.target.files);
                  e.target.value = "";
                }}
              />
            </label>
            {liste.length > 0 && (
              <ul className="zone-envoi-fichiers">
                {liste.map((p) => (
                  <li key={p.id}>
                    <span>{p.nom}</span>
                    {actif && (
                      <button type="button" onClick={() => retirer(p.id)} aria-label={`Retirer ${p.nom}`}>
                        ×
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
      {actif && (
        <>
          <input
            className="zone-envoi-suivi"
            type="text"
            inputMode="text"
            placeholder="Numéro de suivi du retour (facultatif)"
            value={suivi}
            maxLength={40}
            onChange={(e) => setSuivi(e.target.value)}
          />
          {erreur && <p className="zone-envoi-erreur">{erreur}</p>}
          <button type="button" className="bouton-produits" onClick={valider} disabled={!pret}>
            Valider et parler à une conseillère
          </button>
          {!pret && !envoi && (
            <p className="zone-envoi-aide">Ajoutez au moins une photo et la preuve d&apos;envoi pour valider.</p>
          )}
        </>
      )}
    </div>
  );
}

function ListeProduits({
  motif,
  numero,
  intro,
  produits,
  actif,
  onValider,
}: {
  motif: string;
  numero: string;
  intro: string;
  produits: string[];
  actif: boolean;
  onValider: (texte: string) => void;
}) {
  const [coches, setCoches] = useState<string[]>([]);
  const choix = [...produits, AUTRE_PRODUIT];
  const basculer = (p: string) => setCoches((c) => (c.includes(p) ? c.filter((x) => x !== p) : [...c, p]));
  const valider = () => {
    if (coches.length === 0) return;
    const plusieurs = coches.length > 1;
    const debut =
      motif === "manquant"
        ? plusieurs
          ? `J'ai des produits qui manquent à ma commande n° ${numero}`
          : `J'ai un produit qui manque à ma commande n° ${numero}`
        : plusieurs
          ? `J'ai des produits endommagés dans ma commande n° ${numero}`
          : `J'ai un produit endommagé dans ma commande n° ${numero}`;
    onValider(`${debut} : ${coches.join(", ")}`);
  };
  return (
    <div className={`carte-suivi carte-${motif === "manquant" ? "bleu" : "rouge"} carte-produits`}>
      <div className="carte-suivi-texte">
        <TexteMisEnForme texte={intro} />
      </div>
      <ul className="liste-produits">
        {choix.map((p) => (
          <li key={p}>
            <label>
              <input type="checkbox" checked={coches.includes(p)} onChange={() => basculer(p)} disabled={!actif} />
              <span>{p}</span>
            </label>
          </li>
        ))}
      </ul>
      {actif && (
        <button type="button" className="bouton-produits" onClick={valider} disabled={coches.length === 0}>
          Valider et parler à une conseillère
        </button>
      )}
    </div>
  );
}

const LIBELLES_NOTE = ["", "Très déçue", "Déçue", "Correct", "Satisfaite", "Très satisfaite"];

/** 5 étoiles grises : au survol puis au clic, elles deviennent dorées jusqu'au niveau choisi. */
function NotationConseillere({
  avisId,
  conversationId,
  noteInitiale,
}: {
  avisId: string;
  conversationId: string | null;
  noteInitiale: number | null;
}) {
  const [note, setNote] = useState<number | null>(noteInitiale);
  const [survol, setSurvol] = useState(0);
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);

  useEffect(() => {
    if (noteInitiale) setNote(noteInitiale);
  }, [noteInitiale]);

  async function noter(n: number) {
    if (!conversationId || envoi) return;
    const precedente = note;
    setNote(n);
    setEnvoi(true);
    setErreur(null);
    try {
      const rep = await fetch("/api/chat/avis", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId, avisId, note: n }),
      });
      if (!rep.ok) throw new Error();
    } catch {
      setNote(precedente);
      setErreur("Votre note n'a pas pu être enregistrée. Réessayez.");
    } finally {
      setEnvoi(false);
    }
  }

  const allumees = survol || note || 0;
  return (
    <div className="notation">
      <p className="notation-titre">{note ? "Merci pour votre avis !" : "Comment s'est passé votre échange ?"}</p>
      <div className="notation-etoiles" role="radiogroup" aria-label="Notez la conseillère" onMouseLeave={() => setSurvol(0)}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={note === n}
            aria-label={`${n} étoile${n > 1 ? "s" : ""} sur 5`}
            className={`etoile${n <= allumees ? " etoile-allumee" : ""}`}
            onMouseEnter={() => setSurvol(n)}
            onFocus={() => setSurvol(n)}
            onBlur={() => setSurvol(0)}
            onClick={() => noter(n)}
            disabled={envoi}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 2.5l2.94 5.96 6.56.95-4.75 4.63 1.12 6.54L12 17.5l-5.87 3.08 1.12-6.54L2.5 9.41l6.56-.95L12 2.5z" />
            </svg>
          </button>
        ))}
      </div>
      <p className="notation-libelle">{allumees ? LIBELLES_NOTE[allumees] : " "}</p>
      {erreur && <p className="notation-erreur">{erreur}</p>}
    </div>
  );
}

/** « Aujourd'hui · 14:32 », « Hier · 09:05 » ou « 8 déc. · 16:40 ». */
function heureDebut(iso: string): string {
  const d = new Date(iso);
  const heure = d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  const jour = (x: Date) => x.toDateString();
  const hier = new Date();
  hier.setDate(hier.getDate() - 1);
  const date =
    jour(d) === jour(new Date())
      ? "Aujourd'hui"
      : jour(d) === jour(hier)
        ? "Hier"
        : d.toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
  return `${date} · ${heure}`;
}

/** Réponse de l'assistante (ni la cliente, ni une conseillère, ni un avis 🔔). */
function estReponseAgent(m: { role: string; texte: string }): boolean {
  return m.role === "assistant" && m.texte !== "" && !m.texte.startsWith("🔔") && !m.texte.startsWith("👩");
}

/** Rond « E » + « Elyamaje support » au-dessus des réponses de l'assistante. */
function EnteteAgent() {
  return (
    <div className="entete-agent">
      <span className="rond-agent" aria-hidden="true">E</span>
      <span className="nom-agent">Elyamaje support</span>
    </div>
  );
}

export default function Chat() {
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [saisie, setSaisie] = useState("");
  const [enCours, setEnCours] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const [pageOuverte, setPageOuverte] = useState<Page | null>(null);
  const [modeSansIa, setModeSansIa] = useState(false);
  // Qui a la main : assistant, attente (d'une conseillère), conseillere, close.
  const [statut, setStatut] = useState("assistant");
  // Notes déjà données aux conseillères : { idAvis: note }.
  const [notes, setNotes] = useState<Record<string, number>>({});
  // Heure du début de la conversation, affichée en haut du fil.
  const [debut, setDebut] = useState<string | null>(null);
  const finRef = useRef<HTMLDivElement>(null);
  // La cliente est remontée dans le fil : bouton pour redescendre.
  const [loinDuBas, setLoinDuBas] = useState(false);
  const champRef = useRef<HTMLTextAreaElement>(null);

  // Reprend la conversation précédente du visiteur, s'il y en a une.
  useEffect(() => {
    const existant = lireId();
    const id = existant ?? nouvelId();
    if (!existant) ecrireId(id);
    setConversationId(id);
    setDebut(new Date().toISOString());
    fetch("/api/health")
      .then((r) => r.json())
      .then((d: { mode?: string }) => setModeSansIa(d.mode === "sans-ia"))
      .catch(() => {});
    if (existant) {
      fetch(`/api/chat?conversationId=${encodeURIComponent(id)}`)
        .then((r) => (r.ok ? r.json() : { messages: [] }))
        .then((d: { messages: Message[]; statut?: string; notes?: Record<string, number>; debut?: string | null }) => {
          setMessages(d.messages ?? []);
          setStatut(d.statut ?? "assistant");
          setNotes(d.notes ?? {});
          if (d.debut) setDebut(d.debut);
        })
        .catch(() => {});
    }
  }, []);

  // Une conseillère est attendue ou répond : on récupère ses messages toutes les 3 secondes.
  useEffect(() => {
    if (!conversationId || enCours || (statut !== "attente" && statut !== "conseillere")) return;
    const minuteur = setInterval(() => {
      fetch(`/api/chat?conversationId=${encodeURIComponent(conversationId)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { messages: Message[]; statut?: string; notes?: Record<string, number> } | null) => {
          if (!d) return;
          if (d.notes) setNotes(d.notes);
          setMessages((actuels) =>
            d.messages.length !== actuels.length ||
            d.messages[d.messages.length - 1]?.texte !== actuels[actuels.length - 1]?.texte
              ? d.messages
              : actuels,
          );
          setStatut(d.statut ?? "assistant");
        })
        .catch(() => {});
    }, 3000);
    return () => clearInterval(minuteur);
  }, [conversationId, enCours, statut]);

  useEffect(() => {
    finRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, enCours]);

  async function envoyer(texte: string) {
    const contenu = texte.trim();
    if (!contenu || enCours || !conversationId) return;

    setErreur(null);
    setSaisie("");
    setEnCours(true);
    setMessages((m) => [...m, { role: "user", texte: contenu }, { role: "assistant", texte: "" }]);

    try {
      const rep = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId, message: contenu }),
      });
      setModeSansIa(rep.headers.get("X-Agent-Mode") === "sans-ia");
      if (rep.headers.get("X-Statut")) setStatut(rep.headers.get("X-Statut")!);
      if (!rep.ok || !rep.body) {
        const d = await rep.json().catch(() => ({}));
        throw new Error(d.erreur ?? "Le service est momentanément indisponible.");
      }

      const lecteur = rep.body.getReader();
      const decodeur = new TextDecoder();
      for (;;) {
        const { done, value } = await lecteur.read();
        if (done) break;
        const morceau = decodeur.decode(value, { stream: true });
        setMessages((m) => {
          const copie = [...m];
          const dernier = copie[copie.length - 1];
          copie[copie.length - 1] = { ...dernier, texte: dernier.texte + morceau };
          return copie;
        });
      }
    } catch (e) {
      setErreur(e instanceof Error ? e.message : "Une erreur est survenue.");
      // Retire la bulle de réponse restée vide.
      setMessages((m) => (m[m.length - 1]?.texte === "" ? m.slice(0, -1) : m));
    } finally {
      // Pas de réponse automatique (une conseillère a la main) : on retire la bulle vide.
      setMessages((m) => (m[m.length - 1]?.role === "assistant" && m[m.length - 1]?.texte === "" ? m.slice(0, -1) : m));
      setEnCours(false);
      champRef.current?.focus();
    }
  }

  function nouvelleConversation() {
    if (enCours) return;
    const id = nouvelId();
    ecrireId(id);
    setConversationId(id);
    setMessages([]);
    setErreur(null);
    setStatut("assistant");
    setNotes({});
    setDebut(new Date().toISOString());
    champRef.current?.focus();
  }

  const attenteReponse = enCours && messages[messages.length - 1]?.texte === "";

  return (
    <section className="chat" aria-label="Discussion avec la conseillère Elyamaje">
      <header className="chat-entete">
        <div className="chat-avatar" aria-hidden="true">E</div>
        <div className="chat-identite">
          <h1>Elyamaje</h1>
          <p>
            <span className="pastille" aria-hidden="true" />{" "}
            {statut === "attente"
              ? "En attente d'une conseillère…"
              : statut === "conseillere"
                ? "Une conseillère vous répond"
                : "Assistant en ligne"}
          </p>
        </div>
        <button type="button" className="bouton-secondaire" onClick={nouvelleConversation} disabled={enCours}>
          Nouvelle conversation
        </button>
      </header>

      <div
        className="chat-fil"
        aria-live="polite"
        onScroll={(e) => {
          const f = e.currentTarget;
          setLoinDuBas(f.scrollHeight - f.scrollTop - f.clientHeight > 200);
        }}
      >
        {debut && <div className="chat-debut">{heureDebut(debut)}</div>}
        <EnteteAgent />
        <div className="bulle bulle-agent">{ACCUEIL}</div>

        {messages.length === 0 && (
          <div className="suggestions">
            {SUGGESTIONS.map((s) => (
              <button key={s} type="button" className="suggestion" onClick={() => envoyer(s)}>
                {s}
              </button>
            ))}
          </div>
        )}

        {messages.map((m, i) =>
          m.role === "assistant" && m.texte === "" ? null : m.role === "assistant" && m.texte.startsWith("🔔") ? (
            (() => {
              // Fin d'un échange avec une conseillère : le message porte [[avis:ID]] → étoiles à cliquer.
              const avisId = /\[\[avis:(\d+)\]\]/.exec(m.texte)?.[1];
              return (
                <Fragment key={i}>
                  <div className="chat-avis" role="status">
                    <TexteMisEnForme texte={m.texte.replace(/^🔔\s*/, "").replace(/\[\[avis:\d+\]\]/, "")} />
                  </div>
                  {avisId && (
                    <NotationConseillere
                      avisId={avisId}
                      conversationId={conversationId}
                      noteInitiale={notes[avisId] ?? null}
                    />
                  )}
                </Fragment>
              );
            })()
          ) : (
            <Fragment key={i}>
            {estReponseAgent(m) && !(i === 0 ? true : estReponseAgent(messages[i - 1])) && <EnteteAgent />}
            <div
              className={`bulle ${
                m.role === "user" ? "bulle-client" : m.texte.startsWith("👩") ? "bulle-agent bulle-conseillere" : "bulle-agent"
              }${
                m.role === "assistant" && (m.texte.startsWith("[[produits:") || m.texte.startsWith("[[remboursement:"))
                  ? " bulle-produits"
                  : ""
              }`}
            >
              {(() => {
                const remboursement = m.role === "assistant" ? lireRemboursement(m.texte) : null;
                if (remboursement) {
                  // La carte reste active tant que la demande n'a pas été validée ou annulée.
                  const suite = messages.slice(i + 1);
                  const terminee = suite.some(
                    (x) =>
                      (x.role === "user" && /^(Je demande le remboursement|annuler|annule|stop)\b/i.test(x.texte.trim())) ||
                      (x.role === "assistant" && x.texte.startsWith("[[")),
                  );
                  return (
                    <CarteRemboursement
                      {...remboursement}
                      conversationId={conversationId}
                      actif={!terminee && statut === "assistant" && !enCours}
                      onValider={envoyer}
                    />
                  );
                }
                const liste = m.role === "assistant" ? lireProduits(m.texte) : null;
                if (liste) {
                  return (
                    <ListeProduits
                      {...liste}
                      actif={i === messages.length - 1 && statut === "assistant" && !enCours}
                      onValider={envoyer}
                    />
                  );
                }
                const suivi = m.role === "assistant" ? lireCarte(m.texte) : null;
                const reste = suivi ? suivi.suite : m.texte;
                return (
                  <>
                    {suivi && <CarteSuivi etat={suivi.etat} texte={suivi.carte} />}
                    {reste && (
                      <TexteMisEnForme
                        texte={reste}
                        onChoisir={m.role === "assistant" ? envoyer : undefined}
                        onOuvrir={m.role === "assistant" ? setPageOuverte : undefined}
                      />
                    )}
                  </>
                );
              })()}
            </div>
            </Fragment>
          ),
        )}

        {attenteReponse && (
          <div className="bulle bulle-agent ecrit" aria-label="La conseillère écrit">
            <span />
            <span />
            <span />
          </div>
        )}

        {erreur && <div className="chat-erreur" role="alert">{erreur}</div>}
        {loinDuBas && (
          <button
            type="button"
            className="retour-en-bas"
            aria-label="Revenir aux derniers messages"
            title="Revenir aux derniers messages"
            onClick={() => finRef.current?.scrollIntoView({ behavior: "smooth", block: "end" })}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <path d="M12 16.5 5 9.5l1.4-1.4 5.6 5.6 5.6-5.6L19 9.5z" fill="currentColor" />
            </svg>
          </button>
        )}
        <div ref={finRef} />
      </div>

      <form
        className="chat-saisie"
        onSubmit={(e) => {
          e.preventDefault();
          envoyer(saisie);
        }}
      >
        <textarea
          ref={champRef}
          value={saisie}
          onChange={(e) => setSaisie(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              envoyer(saisie);
            }
          }}
          placeholder="Écrivez votre message…"
          rows={1}
          maxLength={2000}
          aria-label="Votre message"
          autoFocus
        />
        <button type="submit" className="bouton-envoyer" disabled={enCours || !saisie.trim()} aria-label="Envoyer">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <path d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z" fill="currentColor" />
          </svg>
        </button>
      </form>
      <p className="chat-mention">
        Assistant Elyamaje : nous vous répondons en temps réel. Pour toute question urgente, demandez à parler à une conseillère directement.
      </p>

      {/* Page Elyamaje (suivi, fidélité) affichée par-dessus le chat : la conversation reste intacte dessous. */}
      {pageOuverte && (
        <div className="page-integree" role="dialog" aria-label={pageOuverte.texte}>
          <div className="page-integree-barre">
            <button type="button" className="bouton-retour" onClick={() => setPageOuverte(null)}>
              ← Revenir au chat
            </button>
            <a href={pageOuverte.url} target="_blank" rel="noopener noreferrer" className="page-integree-onglet">
              Ouvrir dans un onglet ↗
            </a>
          </div>
          <iframe src={pageOuverte.url} title={pageOuverte.texte} className="page-integree-cadre" />
        </div>
      )}
    </section>
  );
}
