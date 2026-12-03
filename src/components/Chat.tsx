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
  "Bonjour et bienvenue chez Elyamaje ! Je suis votre conseillère en ligne. Posez-moi vos questions sur nos produits, la livraison, les retours ou nos formations.";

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
  const finRef = useRef<HTMLDivElement>(null);
  const champRef = useRef<HTMLTextAreaElement>(null);

  // Reprend la conversation précédente du visiteur, s'il y en a une.
  useEffect(() => {
    const existant = lireId();
    const id = existant ?? nouvelId();
    if (!existant) ecrireId(id);
    setConversationId(id);
    fetch("/api/health")
      .then((r) => r.json())
      .then((d: { mode?: string }) => setModeSansIa(d.mode === "sans-ia"))
      .catch(() => {});
    if (existant) {
      fetch(`/api/chat?conversationId=${encodeURIComponent(id)}`)
        .then((r) => (r.ok ? r.json() : { messages: [] }))
        .then((d: { messages: Message[]; statut?: string }) => {
          setMessages(d.messages ?? []);
          setStatut(d.statut ?? "assistant");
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
        .then((d: { messages: Message[]; statut?: string } | null) => {
          if (!d) return;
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
    champRef.current?.focus();
  }

  const attenteReponse = enCours && messages[messages.length - 1]?.texte === "";
  const avecConseillere = statut === "attente" || statut === "conseillere";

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
        {!avecConseillere && (
          <button
            type="button"
            className="bouton-secondaire bouton-conseillere"
            onClick={() => envoyer("Parler à une conseillère")}
            disabled={enCours}
          >
            👩 Conseillère
          </button>
        )}
        <button type="button" className="bouton-secondaire" onClick={nouvelleConversation} disabled={enCours}>
          Nouvelle conversation
        </button>
      </header>

      <div className="chat-fil" aria-live="polite">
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
            <div key={i} className="chat-avis" role="status">
              <TexteMisEnForme texte={m.texte.replace(/^🔔\s*/, "")} />
            </div>
          ) : (
            <div
              key={i}
              className={`bulle ${
                m.role === "user" ? "bulle-client" : m.texte.startsWith("👩") ? "bulle-agent bulle-conseillere" : "bulle-agent"
              }`}
            >
              <TexteMisEnForme
                texte={m.texte}
                onChoisir={m.role === "assistant" ? envoyer : undefined}
                onOuvrir={m.role === "assistant" ? setPageOuverte : undefined}
              />
            </div>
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
        Assistant Elyamaje : nous vous répondons en temps réel. Pour toute question urgente, appelez-nous au 04 91 84 77 50.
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
