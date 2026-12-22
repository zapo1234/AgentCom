"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import AssistantDolibarr from "@/components/AssistantDolibarr";

interface Resume {
  id: string;
  statut: "attente" | "conseillere" | "close";
  conseillere: string | null;
  demandeLe: string | null;
  dernierMessage: string | null;
  apercu: string;
  nonLus: number;
}

interface Detail {
  messages: { role: "user" | "assistant"; texte: string }[];
  statut: string;
  conseillere: string | null;
  pieces?: { id: number; type: "photo" | "preuve"; nom: string; mime: string; taille: number }[];
  /** Notes données par la cliente : { idAvis: note sur 5 }. */
  notes?: Record<string, number>;
}

const LIBELLES_PIECES = { photo: "📷 Photos des produits", preuve: "🧾 Preuve d'envoi du retour" } as const;

/** Fichiers envoyés par la cliente pour son remboursement : vignettes cliquables. */
function PiecesJointes({ pieces }: { pieces: NonNullable<Detail["pieces"]> }) {
  return (
    <div className="poste-pieces">
      {(["photo", "preuve"] as const).map((type) => {
        const liste = pieces.filter((p) => p.type === type);
        if (liste.length === 0) return null;
        return (
          <div key={type} className="poste-pieces-groupe">
            <strong>{LIBELLES_PIECES[type]}</strong>
            <div className="poste-pieces-liste">
              {liste.map((p) => (
                <a
                  key={p.id}
                  className="poste-piece"
                  href={`/api/conseillere/fichiers/${p.id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={`${p.nom} (${Math.max(1, Math.round(p.taille / 1024))} Ko)`}
                >
                  {p.mime.startsWith("image/") && p.mime !== "image/heic" ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`/api/conseillere/fichiers/${p.id}`} alt={p.nom} loading="lazy" />
                  ) : (
                    <span className="poste-piece-doc">{p.mime === "application/pdf" ? "PDF" : "HEIC"}</span>
                  )}
                  <span className="poste-piece-nom">{p.nom}</span>
                </a>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

const CLE_PRENOM = "elyamaje-conseillere-prenom";

/** Petit signal sonore quand une nouvelle cliente attend (page ouverte uniquement). */
function bip() {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.value = 0.15;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
  } catch {
    /* son indisponible */
  }
}

function depuis(date: string | null): string {
  if (!date) return "";
  const min = Math.max(0, Math.round((Date.now() - new Date(date).getTime()) / 60000));
  if (min < 1) return "à l'instant";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return h < 24 ? `${h} h` : `${Math.floor(h / 24)} j`;
}

// Retire le gras et le marqueur des cartes de suivi (« [[suivi:expediee]] » → « 📦 Suivi : »).
const SANS_GRAS = (t: string) => t.replace(/^\[\[suivi:[a-z]+\]\]\n?/, "📦 Suivi : ")
    .replace(/^\[\[produits:[a-z]+:[^\]]*\]\]\n?/, "🧾 Produits proposés : ")
    .replace(/^\[\[remboursement:[^\]]*\]\]\n?/, "💶 Remboursement : ")
    .replace(/\[\[avis:\d+\]\]/, "")
    .replace(/\*\*/g, "");

/** « Note de la cliente : ★★★★☆ 4/5 » sous le message de fin, ou « pas encore notée ». */
function noteCliente(texte: string, notes: Record<string, number> | undefined): string | null {
  const id = /\[\[avis:(\d+)\]\]/.exec(texte)?.[1];
  if (!id) return null;
  const note = notes?.[id];
  return note
    ? `Note de la cliente : ${"★".repeat(note)}${"☆".repeat(5 - note)} ${note}/5`
    : "Note de la cliente : pas encore notée";
}

export default function PosteConseillere() {
  const [etat, setEtat] = useState<"chargement" | "connexion" | "poste">("chargement");
  const [configure, setConfigure] = useState(true);
  const [motDePasse, setMotDePasse] = useState("");
  const [prenom, setPrenom] = useState("");
  const [erreur, setErreur] = useState<string | null>(null);
  const [liste, setListe] = useState<Resume[]>([]);
  const [choisie, setChoisie] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [reponse, setReponse] = useState("");
  const [envoi, setEnvoi] = useState(false);
  // Menu : conversations clientes ou assistant Dolibarr.
  const [vue, setVue] = useState<"conversations" | "dolibarr">("conversations");
  const nbAttente = useRef(-1);
  const finRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      setPrenom(localStorage.getItem(CLE_PRENOM) ?? "");
    } catch {
      /* stockage indisponible */
    }
    fetch("/api/conseillere/connexion")
      .then((r) => r.json())
      .then((d: { configure: boolean; connectee: boolean }) => {
        setConfigure(d.configure);
        setEtat(d.connectee ? "poste" : "connexion");
      })
      .catch(() => setEtat("connexion"));
  }, []);

  function memoriserPrenom(p: string) {
    setPrenom(p);
    try {
      localStorage.setItem(CLE_PRENOM, p.trim());
    } catch {
      /* stockage indisponible */
    }
  }

  async function seConnecter(e: React.FormEvent) {
    e.preventDefault();
    setErreur(null);
    if (!prenom.trim()) return setErreur("Indiquez votre prénom : il s'affiche chez la cliente.");
    const r = await fetch("/api/conseillere/connexion", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ motDePasse }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return setErreur(d.erreur ?? "Connexion impossible.");
    memoriserPrenom(prenom);
    setMotDePasse("");
    setEtat("poste");
  }

  const allerALaConnexion = useCallback(() => setEtat("connexion"), []);

  async function seDeconnecter() {
    await fetch("/api/conseillere/connexion", { method: "DELETE" }).catch(() => {});
    setEtat("connexion");
    setChoisie(null);
    setDetail(null);
  }

  const chargerListe = useCallback(async () => {
    const r = await fetch("/api/conseillere/conversations").catch(() => null);
    if (!r) return;
    if (r.status === 401) return setEtat("connexion");
    if (!r.ok) return;
    const d: { conversations: Resume[] } = await r.json();
    setListe(d.conversations);
    const n = d.conversations.filter((c) => c.statut === "attente").length;
    if (nbAttente.current >= 0 && n > nbAttente.current) bip();
    nbAttente.current = n;
    document.title = n > 0 ? `(${n}) Poste conseillère – Elyamaje` : "Poste conseillère – Elyamaje";
  }, []);

  const chargerDetail = useCallback(async (id: string) => {
    const r = await fetch(`/api/conseillere/conversations/${id}`).catch(() => null);
    if (!r) return;
    if (r.status === 401) return setEtat("connexion");
    if (r.ok) setDetail(await r.json());
  }, []);

  // Liste rafraîchie toutes les 4 s, conversation ouverte toutes les 3 s.
  useEffect(() => {
    if (etat !== "poste") return;
    chargerListe();
    const t = setInterval(chargerListe, 4000);
    return () => clearInterval(t);
  }, [etat, chargerListe]);

  useEffect(() => {
    if (etat !== "poste" || !choisie) return;
    chargerDetail(choisie);
    const t = setInterval(() => chargerDetail(choisie), 3000);
    return () => clearInterval(t);
  }, [etat, choisie, chargerDetail]);

  useEffect(() => {
    finRef.current?.scrollIntoView({ block: "end" });
  }, [detail?.messages.length]);

  async function agir(action: "prendre" | "message" | "rendre" | "clore", texte = "") {
    if (!choisie) return;
    if (!prenom.trim()) return setErreur("Indiquez votre prénom en haut de la page.");
    setEnvoi(true);
    const r = await fetch(`/api/conseillere/conversations/${choisie}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, prenom: prenom.trim(), texte }),
    }).catch(() => null);
    setEnvoi(false);
    if (!r) return setErreur("Connexion au serveur impossible.");
    if (r.status === 401) return setEtat("connexion");
    if (!r.ok) {
      const d = await r.json().catch(() => ({}));
      return setErreur(d.erreur ?? "Action impossible.");
    }
    setErreur(null);
    if (action === "message") setReponse("");
    await Promise.all([chargerDetail(choisie), chargerListe()]);
  }

  // ------------------------------------------------------------------ Connexion
  if (etat === "chargement") return <main className="poste-centre">Chargement…</main>;

  if (etat === "connexion") {
    return (
      <main className="poste-centre">
        <form className="poste-connexion" onSubmit={seConnecter}>
          <h1>Poste conseillère</h1>
          <p>Elyamaje – réservé à l&apos;équipe</p>
          {!configure && (
            <p className="poste-erreur">
              Poste non configuré : ajoutez <code>CONSEILLERE_MOT_DE_PASSE</code> dans le fichier .env puis relancez
              l&apos;application.
            </p>
          )}
          <label>
            Votre prénom (affiché chez la cliente)
            <input value={prenom} onChange={(e) => setPrenom(e.target.value)} maxLength={30} autoComplete="given-name" />
          </label>
          <label>
            Mot de passe
            <input
              type="password"
              value={motDePasse}
              onChange={(e) => setMotDePasse(e.target.value)}
              autoComplete="current-password"
            />
          </label>
          {erreur && <p className="poste-erreur">{erreur}</p>}
          <button type="submit" className="poste-bouton">
            Se connecter
          </button>
        </form>
      </main>
    );
  }

  // ------------------------------------------------------------------ Poste
  const groupes: { titre: string; statut: Resume["statut"] }[] = [
    { titre: "En attente", statut: "attente" },
    { titre: "En cours", statut: "conseillere" },
    { titre: "Terminées (14 jours)", statut: "close" },
  ];

  const nbAttenteListe = liste.filter((c) => c.statut === "attente").length;
  const menu = (
    <nav className="poste-menu" aria-label="Menu du poste">
      <button
        type="button"
        className={`poste-onglet ${vue === "conversations" ? "actif" : ""}`}
        onClick={() => setVue("conversations")}
      >
        💬 Conversations
        {nbAttenteListe > 0 && <span className="poste-badge">{nbAttenteListe}</span>}
      </button>
      <button
        type="button"
        className={`poste-onglet ${vue === "dolibarr" ? "actif" : ""}`}
        onClick={() => setVue("dolibarr")}
      >
        🔎 Dolibarr
      </button>
    </nav>
  );

  if (vue === "dolibarr") {
    return (
      <main className="poste poste-vue-dolibarr">
        <header className="poste-entete">
          <strong>Poste conseillère</strong>
          {menu}
          <button type="button" className="poste-lien" onClick={seDeconnecter}>
            Se déconnecter
          </button>
        </header>
        <AssistantDolibarr onDeconnexion={allerALaConnexion} />
      </main>
    );
  }

  return (
    <main className={`poste ${choisie ? "poste-avec-conversation" : ""}`}>
      <header className="poste-entete">
        <strong>Poste conseillère</strong>
        {menu}
        <label className="poste-prenom">
          Prénom :
          <input value={prenom} onChange={(e) => memoriserPrenom(e.target.value)} maxLength={30} />
        </label>
        <button type="button" className="poste-lien" onClick={seDeconnecter}>
          Se déconnecter
        </button>
      </header>

      <aside className="poste-liste">
        {groupes.map((g) => {
          const items = liste.filter((c) => c.statut === g.statut);
          return (
            <section key={g.statut}>
              <h2>
                {g.titre} ({items.length})
              </h2>
              {items.length === 0 && <p className="poste-vide">Aucune</p>}
              {items.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`poste-item ${c.id === choisie ? "actif" : ""} ${c.statut === "attente" ? "urgent" : ""}`}
                  onClick={() => {
                    setChoisie(c.id);
                    setDetail(null);
                    setErreur(null);
                  }}
                >
                  <span className="poste-item-haut">
                    <span>
                      {c.statut === "attente" ? "●" : "○"} Cliente #{c.id.slice(0, 4).toUpperCase()}
                      {c.conseillere && c.statut !== "attente" ? ` · ${c.conseillere}` : ""}
                    </span>
                    <span className="poste-item-temps">{depuis(c.dernierMessage)}</span>
                  </span>
                  <span className="poste-item-apercu">
                    {c.nonLus > 0 && c.id !== choisie && <span className="poste-badge">{c.nonLus}</span>}
                    {c.apercu || "…"}
                  </span>
                </button>
              ))}
            </section>
          );
        })}
      </aside>

      <section className="poste-conversation">
        {!choisie ? (
          <p className="poste-vide poste-invite">Choisissez une cliente dans la liste.</p>
        ) : (
          <>
            <div className="poste-conv-entete">
              <button type="button" className="poste-lien poste-retour" onClick={() => setChoisie(null)}>
                ← Liste
              </button>
              <span>
                Cliente #{choisie.slice(0, 4).toUpperCase()}
                {detail?.statut === "conseillere" && detail.conseillere ? ` · avec ${detail.conseillere}` : ""}
                {detail?.statut === "attente" ? " · en attente" : ""}
                {detail?.statut === "close" ? " · clôturée" : ""}
                {detail?.statut === "assistant" ? " · rendue à l'assistante" : ""}
              </span>
            </div>

            {detail?.pieces && detail.pieces.length > 0 && <PiecesJointes pieces={detail.pieces} />}

            <div className="poste-fil">
              {!detail && <p className="poste-vide">Chargement…</p>}
              {detail?.messages.map((m, i) => {
                const avis = m.role === "assistant" && m.texte.startsWith("🔔");
                const conseillere = m.role === "assistant" && m.texte.startsWith("👩");
                return (
                  <div
                    key={i}
                    className={`poste-msg ${m.role === "user" ? "client" : avis ? "avis" : conseillere ? "conseillere" : "assistante"}`}
                  >
                    {!avis && (
                      <span className="poste-msg-qui">
                        {m.role === "user" ? "Cliente" : conseillere ? "Conseillère" : "🤖 Assistante"}
                      </span>
                    )}
                    {SANS_GRAS(m.texte.replace(/^(🔔|👩)\s*/, ""))}
                    {avis && noteCliente(m.texte, detail.notes) && (
                      <span className="poste-note">{noteCliente(m.texte, detail.notes)}</span>
                    )}
                  </div>
                );
              })}
              <div ref={finRef} />
            </div>

            {erreur && <p className="poste-erreur">{erreur}</p>}

            <div className="poste-actions">
              {detail?.statut !== "conseillere" || detail.conseillere !== prenom.trim() ? (
                <button type="button" className="poste-bouton" onClick={() => agir("prendre")} disabled={envoi}>
                  Prendre en charge
                </button>
              ) : null}
              <button type="button" className="poste-lien" onClick={() => agir("rendre")} disabled={envoi}>
                Rendre la main à l&apos;assistante
              </button>
              <button type="button" className="poste-lien" onClick={() => agir("clore")} disabled={envoi}>
                Clore
              </button>
            </div>

            <form
              className="poste-saisie"
              onSubmit={(e) => {
                e.preventDefault();
                if (reponse.trim()) agir("message", reponse.trim());
              }}
            >
              <textarea
                value={reponse}
                onChange={(e) => setReponse(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    if (reponse.trim()) agir("message", reponse.trim());
                  }
                }}
                placeholder={`Répondre en tant que ${prenom.trim() || "…"} (Entrée pour envoyer)`}
                rows={2}
                maxLength={2000}
              />
              <button type="submit" className="poste-bouton" disabled={envoi || !reponse.trim()}>
                Envoyer
              </button>
            </form>
          </>
        )}
      </section>
    </main>
  );
}
