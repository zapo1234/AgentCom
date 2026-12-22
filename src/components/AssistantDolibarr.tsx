"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import type { Carte, Contexte, ReponseAssistant } from "@/lib/assistantDolibarr";
import type { Client, Commande, Facture, LigneDocument, ModePaiement, Produit } from "@/lib/dolibarr";
import type { Brouillon } from "@/lib/creationColliship";

interface Message {
  role: "conseillere" | "assistant";
  texte: string;
  cartes?: Carte[];
}

// Historique gardé en mémoire de la page : il reste quand on passe d'un onglet à l'autre,
// et il est vidé quand on rafraîchit la page.
let memoire: { messages: Message[]; contexte: Contexte } = { messages: [], contexte: {} };
// Débuts de phrase : un clic les met dans la zone de saisie, la conseillère complète.
const DEBUTS = [
  "Je cherche les clients qui s'appellent ",
  "Je veux les informations sur la commande numéro ",
  "La facture de la commande ",
  "Je cherche des produits ",
  "Combien de clients ?",
  "Combien de nouveaux clients depuis 3 mois ?",
  "Créer une commande Colliship",
];
/** Débuts envoyés directement au clic (questions complètes). */
const direct = (e: string) => e.endsWith("?") || e === "Créer une commande Colliship";
const CLE_PRENOM = "elyamaje-conseillere-prenom";

type CarteCreationDonnees = Extract<Carte, { type: "creation" }>;
// Fiches déjà validées (ou client déjà créé) : gardé même si on change d'onglet, pour ne jamais créer deux fois.
const fichesTraitees = new WeakMap<object, { faite: boolean; clientCreeId: string }>();
interface LignePanier {
  produit: Produit;
  quantite: number;
}

const CHAMPS_CLIENT: { champ: keyof Brouillon; libelle: string; obligatoire?: boolean }[] = [
  { champ: "prenom", libelle: "Prénom", obligatoire: true },
  { champ: "nom", libelle: "Nom", obligatoire: true },
  { champ: "adresse", libelle: "Adresse", obligatoire: true },
  { champ: "codePostal", libelle: "Code postal", obligatoire: true },
  { champ: "ville", libelle: "Ville", obligatoire: true },
  { champ: "telephone", libelle: "Téléphone" },
  { champ: "email", libelle: "E-mail" },
];

/**
 * Fiche de création d'un client Colliship : infos modifiables, recherche et choix des produits,
 * moyen de paiement, puis bouton « Valider la commande » (rien n'est créé avant).
 */
function CarteCreation({
  carte,
  onReponse,
  onDeconnexion,
}: {
  carte: CarteCreationDonnees;
  onReponse: (r: ReponseAssistant) => void;
  onDeconnexion: () => void;
}) {
  const [client, setClient] = useState<Brouillon>(carte.brouillon);
  const [existantId, setExistantId] = useState<string>("");
  const [clientCreeId, setClientCreeId] = useState<string>(() => fichesTraitees.get(carte)?.clientCreeId ?? "");
  const [panier, setPanier] = useState<LignePanier[]>([]);
  const [aChoisir, setAChoisir] = useState(() => carte.suggestions);
  const [recherche, setRecherche] = useState("");
  const [resultats, setResultats] = useState<Produit[]>([]);
  const [page, setPage] = useState(0);
  const [plus, setPlus] = useState(false);
  const [charge, setCharge] = useState(false);
  const demandeRef = useRef(0);
  const [paiement, setPaiement] = useState(
    carte.paiements.some((p) => p.code === carte.brouillon.paiement) ? carte.brouillon.paiement : "DONS",
  );
  const [etat, setEtat] = useState<"edition" | "envoi" | "faite">(() =>
    fichesTraitees.get(carte)?.faite ? "faite" : "edition",
  );
  const [erreur, setErreur] = useState("");

  const total = panier.reduce((t, l) => t + l.produit.prixTtc * l.quantite, 0);
  const manque = existantId || clientCreeId ? [] : CHAMPS_CLIENT.filter((c) => c.obligatoire && !String(client[c.champ]).trim());
  const verrouille = etat === "envoi" || etat === "faite";

  function ajouter(produit: Produit, quantite = 1) {
    setPanier((p) => {
      const deja = p.find((l) => l.produit.id === produit.id);
      if (deja) return p.map((l) => (l.produit.id === produit.id ? { ...l, quantite: Math.min(999, l.quantite + quantite) } : l));
      return [...p, { produit, quantite }];
    });
  }

  // Liste des produits : tout le catalogue, filtré pendant que la conseillère tape.
  async function charger(texte: string, numero: number) {
    const id = ++demandeRef.current;
    setCharge(true);
    setErreur("");
    const rep = await fetch("/api/conseillere/dolibarr", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "produits", recherche: texte.trim(), page: numero }),
    }).catch(() => null);
    if (id !== demandeRef.current) return; // une recherche plus récente est partie
    setCharge(false);
    if (rep?.status === 401) return onDeconnexion();
    const d = (await rep?.json().catch(() => null)) as { produits?: Produit[]; plus?: boolean; erreur?: string } | null;
    if (!rep?.ok || !d) return setErreur(d?.erreur ?? "Recherche impossible.");
    setResultats((r) => (numero === 0 ? (d.produits ?? []) : [...r, ...(d.produits ?? [])]));
    setPlus(!!d.plus);
    setPage(numero);
  }

  useEffect(() => {
    if (fichesTraitees.get(carte)?.faite) return;
    const minuteur = setTimeout(() => charger(recherche, 0), recherche ? 300 : 0);
    return () => clearTimeout(minuteur);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recherche]);

  async function valider() {
    if (verrouille || panier.length === 0 || manque.length > 0) return;
    setEtat("envoi");
    setErreur("");
    let conseillere = "";
    try {
      conseillere = localStorage.getItem(CLE_PRENOM) ?? "";
    } catch {
      /* stockage indisponible */
    }
    const id = existantId || clientCreeId;
    const rep = await fetch("/api/conseillere/dolibarr", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "commander",
        clientId: id || undefined,
        client: id ? undefined : client,
        lignes: panier.map((l) => ({ id: l.produit.id, quantite: l.quantite })),
        paiement,
        conseillere,
      }),
    }).catch(() => null);
    if (rep?.status === 401) return onDeconnexion();
    const d = (await rep?.json().catch(() => null)) as (ReponseAssistant & { erreur?: string; clientCreeId?: string }) | null;
    if (!rep?.ok || !d) {
      setEtat("edition");
      return setErreur(d?.erreur ?? "Connexion au serveur impossible.");
    }
    if (d.clientCreeId) setClientCreeId(d.clientCreeId);
    const reussie = !!d.cartes?.some((c) => c.type === "commande");
    fichesTraitees.set(carte, { faite: reussie, clientCreeId: d.clientCreeId || clientCreeId });
    setEtat(reussie ? "faite" : "edition");
    if (!reussie) setErreur(d.texte.replace(/^⚠️\s*/, ""));
    onReponse(d);
  }

  return (
    <div className="doli-carte doli-creation">
      <div className="doli-carte-titre">
        <strong>🆕 Nouveau client Colliship</strong>
        {!existantId && <span className="doli-statut doli-bleu">{clientCreeId ? "Client créé" : `Code ${carte.codeClient}`}</span>}
      </div>

      {carte.semblables.length > 0 && !clientCreeId && (
        <div className="doli-semblables">
          <span className="doli-doux">Ce client existe peut-être déjà :</span>
          <label className="doli-radio">
            <input type="radio" checked={!existantId} disabled={verrouille} onChange={() => setExistantId("")} /> Créer un nouveau client
          </label>
          {carte.semblables.map((c) => (
            <label key={c.id} className="doli-radio">
              <input type="radio" checked={existantId === c.id} disabled={verrouille} onChange={() => setExistantId(c.id)} />{" "}
              Utiliser <strong>{c.nom}</strong>{" "}
              <span className="doli-doux">{[c.codeClient, c.email, [c.codePostal, c.ville].filter(Boolean).join(" ")].filter(Boolean).join(" · ")}</span>
            </label>
          ))}
        </div>
      )}

      {!existantId && (
        <div className="doli-formulaire">
          {CHAMPS_CLIENT.map((c) => (
            <label key={c.champ} className={c.champ === "adresse" ? "doli-large" : ""}>
              <span>
                {c.libelle}
                {c.obligatoire && " *"}
              </span>
              <input
                value={String(client[c.champ])}
                disabled={verrouille || !!clientCreeId}
                maxLength={c.champ === "adresse" ? 200 : 120}
                onChange={(e) => setClient({ ...client, [c.champ]: e.target.value })}
              />
            </label>
          ))}
          {!clientCreeId && (
            <button
              type="button"
              className="doli-lien"
              disabled={verrouille}
              onClick={() => setClient({ ...client, prenom: client.nom, nom: client.prenom })}
            >
              ⇄ Inverser prénom et nom
            </button>
          )}
        </div>
      )}

      <div className="doli-section">Produits</div>
      {aChoisir.map((s, i) => (
        <div key={i} className="doli-a-choisir">
          <span>
            « {s.recherche} » × {s.quantite} :{" "}
            {s.produits.length === 0 ? (
              <span className="doli-doux">aucun produit trouvé, cherchez-le dans la liste ci-dessous.</span>
            ) : (
              "sélectionnez le produit :"
            )}
          </span>
          {s.produits.map((p) => (
            <button
              key={p.id}
              type="button"
              className="doli-choix"
              disabled={verrouille}
              onClick={() => {
                ajouter(p, s.quantite);
                setAChoisir((a) => a.filter((x) => x !== s));
              }}
            >
              {p.libelle} · {euros(p.prixTtc)}
              {p.stock !== null && ` · stock ${p.stock}`}
            </button>
          ))}
        </div>
      ))}

      {!verrouille && (
        <>
          <div className="doli-recherche-produit">
            <input
              value={recherche}
              placeholder="Filtrer les produits (nom ou référence)…"
              maxLength={60}
              onChange={(e) => setRecherche(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
            />
            {recherche && (
              <button type="button" className="doli-lien" onClick={() => setRecherche("")}>
                Tout afficher
              </button>
            )}
          </div>
          <div className="doli-resultats">
            {resultats.map((p) => {
              const choisi = panier.find((l) => l.produit.id === p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`doli-ligne-client ${choisi ? "doli-choisi" : ""}`}
                  onClick={() => ajouter(p)}
                >
                  <strong>
                    {choisi ? `✓ ${choisi.quantite} × ` : "+ "}
                    {p.libelle}
                  </strong>
                  <span className="doli-doux">
                    {[p.ref, euros(p.prixTtc), p.stock === null ? "" : `stock ${p.stock}`].filter(Boolean).join(" · ")}
                  </span>
                </button>
              );
            })}
            {!charge && resultats.length === 0 && <span className="doli-doux">Aucun produit trouvé.</span>}
            {charge && <span className="doli-doux">Chargement…</span>}
            {plus && !charge && (
              <button type="button" className="doli-choix" onClick={() => charger(recherche, page + 1)}>
                Voir plus de produits
              </button>
            )}
          </div>
        </>
      )}

      {panier.length > 0 && (
        <table className="doli-table">
          <thead>
            <tr>
              <th>Produit</th>
              <th className="doli-num">Prix TTC</th>
              <th className="doli-num">Qté</th>
              <th className="doli-num">Total</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {panier.map((l) => (
              <tr key={l.produit.id}>
                <td>
                  {l.produit.libelle} <span className="doli-doux">{l.produit.ref}</span>
                  {l.produit.stock !== null && l.produit.stock < l.quantite && <span className="doli-rupture"> · stock {l.produit.stock}</span>}
                </td>
                <td className="doli-num">{euros(l.produit.prixTtc)}</td>
                <td className="doli-num">
                  <input
                    className="doli-qte"
                    type="number"
                    min={1}
                    max={999}
                    value={l.quantite}
                    disabled={verrouille}
                    onChange={(e) => {
                      const q = Math.min(999, Math.max(1, Math.floor(Number(e.target.value) || 1)));
                      setPanier((p) => p.map((x) => (x.produit.id === l.produit.id ? { ...x, quantite: q } : x)));
                    }}
                  />
                </td>
                <td className="doli-num">{euros(l.produit.prixTtc * l.quantite)}</td>
                <td>
                  {!verrouille && (
                    <button
                      type="button"
                      className="doli-lien"
                      title="Retirer"
                      onClick={() => setPanier((p) => p.filter((x) => x.produit.id !== l.produit.id))}
                    >
                      ✕
                    </button>
                  )}
                </td>
              </tr>
            ))}
            <tr>
              <td colSpan={3}>
                <strong>Total TTC</strong>
              </td>
              <td className="doli-num">
                <strong>{euros(total)}</strong>
              </td>
              <td />
            </tr>
          </tbody>
        </table>
      )}

      <div className="doli-pied-creation">
        <label>
          Paiement{" "}
          <select value={paiement} disabled={verrouille} onChange={(e) => setPaiement(e.target.value)}>
            {carte.paiements.map((p: ModePaiement) => (
              <option key={p.code} value={p.code}>
                {p.libelle}
              </option>
            ))}
          </select>
        </label>
        {etat === "faite" ? (
          <span className="doli-statut doli-vert">Commande créée ✓</span>
        ) : (
          <button
            type="button"
            className="poste-bouton"
            disabled={verrouille || panier.length === 0 || manque.length > 0}
            onClick={valider}
          >
            {etat === "envoi" ? "Création en cours…" : "Valider la commande"}
          </button>
        )}
      </div>
      {manque.length > 0 && <p className="doli-doux">À compléter : {manque.map((m) => m.libelle.toLowerCase()).join(", ")}.</p>}
      {panier.length === 0 && etat !== "faite" && <p className="doli-doux">Ajoutez au moins un produit.</p>}
      {erreur && <p className="poste-erreur">⚠️ {erreur}</p>}
    </div>
  );
}

const euros = (n: number) => n.toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
const jour = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("fr-FR") : "—");

/** Texte avec **gras** et lignes « ▸ … » cliquables. */
function Texte({ texte, onChoisir }: { texte: string; onChoisir: (t: string) => void }) {
  return (
    <>
      {texte.split("\n").map((ligne, i) => {
        const morceaux = ligne.split(/\*\*(.+?)\*\*/g).map((m, j) => (j % 2 ? <strong key={j}>{m}</strong> : m));
        if (ligne.startsWith("▸ ")) {
          return (
            <button key={i} type="button" className="doli-choix" onClick={() => onChoisir(ligne.slice(2))}>
              {ligne.slice(2)}
            </button>
          );
        }
        return <p key={i}>{morceaux.length ? morceaux : " "}</p>;
      })}
    </>
  );
}

function Lignes({ lignes }: { lignes: LigneDocument[] }) {
  if (lignes.length === 0) return null;
  return (
    <table className="doli-table">
      <thead>
        <tr>
          <th>Produit</th>
          <th className="doli-num">Qté</th>
          <th className="doli-num">Total TTC</th>
        </tr>
      </thead>
      <tbody>
        {lignes.map((l, i) => (
          <tr key={i}>
            <td>
              {l.libelle || l.ref}
              {l.ref && l.libelle && <span className="doli-doux"> · {l.ref}</span>}
            </td>
            <td className="doli-num">{l.quantite}</td>
            <td className="doli-num">{euros(l.totalTtc)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Coordonnees({ client }: { client: Client }) {
  return (
    <div className="doli-coord">
      {client.email && <span>✉️ {client.email}</span>}
      {client.telephone && <span>📞 {client.telephone}</span>}
      {(client.adresse || client.ville) && (
        <span>
          📍 {[client.adresse, `${client.codePostal} ${client.ville}`.trim()].filter(Boolean).join(", ")}
        </span>
      )}
      {client.codeClient && <span className="doli-doux">Code client : {client.codeClient}</span>}
    </div>
  );
}

function LienPdf({ facture }: { facture: Facture }) {
  if (!facture.pdf) return <span className="doli-doux">PDF non généré</span>;
  return (
    <a className="doli-pdf" href={`/api/conseillere/dolibarr/factures/${facture.id}/pdf`} target="_blank" rel="noopener noreferrer">
      📄 PDF
    </a>
  );
}

function Statut({ texte, ton }: { texte: string; ton: "vert" | "rouge" | "bleu" | "gris" }) {
  return <span className={`doli-statut doli-${ton}`}>{texte}</span>;
}

function tonCommande(c: Commande): "vert" | "rouge" | "bleu" | "gris" {
  if (c.statut === "Annulée") return "rouge";
  if (c.statut === "Livrée") return "vert";
  if (c.statut === "Brouillon") return "gris";
  return "bleu";
}

function CarteFacture({ facture, client }: { facture: Facture; client: Client | null }) {
  return (
    <div className="doli-carte">
      <div className="doli-carte-titre">
        <strong>
          {facture.idw ? <>🧾 Commande {facture.idw} <span className="doli-doux">· facture {facture.ref}</span></> : <>🧾 Facture {facture.ref}</>}
        </strong>
        <Statut texte={facture.payee ? "Payée" : facture.statut} ton={facture.payee ? "vert" : facture.statut === "Brouillon" ? "gris" : "rouge"} />
      </div>
      <div className="doli-infos">
        {facture.preparateur && <span>Préparateur : <strong>{facture.preparateur}</strong></span>}
        {facture.emballeur && <span>Emballeur : <strong>{facture.emballeur}</strong></span>}
        {facture.idc && <span>Coupon : {facture.idc}</span>}
        <span>Date : {jour(facture.date)}</span>
        <span>Total TTC : <strong>{euros(facture.totalTtc)}</strong></span>
        {!facture.payee && facture.resteAPayer > 0 && <span>Reste à payer : {euros(facture.resteAPayer)}</span>}
        {client && <span>Client : {client.nom}</span>}
        <LienPdf facture={facture} />
      </div>
      <Lignes lignes={facture.lignes} />
    </div>
  );
}

function CarteDolibarr({
  carte,
  onChoisir,
  onOuvrirClient,
  onReponse,
  onDeconnexion,
}: {
  carte: Carte;
  onChoisir: (t: string) => void;
  onOuvrirClient: (id: string) => void;
  onReponse: (r: ReponseAssistant) => void;
  onDeconnexion: () => void;
}) {
  switch (carte.type) {
    case "creation":
      return <CarteCreation carte={carte} onReponse={onReponse} onDeconnexion={onDeconnexion} />;
    case "nombre":
      return (
        <div className="doli-carte doli-nombre">
          <span className="doli-gros">
            {carte.total}
            {carte.plus ? "+" : ""}
          </span>
          <span>{carte.libelle}</span>
        </div>
      );
    case "clients":
      return (
        <div className="doli-carte">
          {carte.clients.map((c) => (
            <button key={c.id} type="button" className="doli-ligne-client" onClick={() => onOuvrirClient(c.id)}>
              <strong>{c.nom}</strong>
              <span className="doli-doux">
                {[c.email, c.ville, c.creeLe ? `créé le ${jour(c.creeLe)}` : ""].filter(Boolean).join(" · ")}
              </span>
            </button>
          ))}
        </div>
      );
    case "client":
      return (
        <div className="doli-carte">
          <div className="doli-carte-titre">
            <strong>👤 {carte.client.nom}</strong>
          </div>
          <Coordonnees client={carte.client} />
          {carte.commandes.length > 0 && (
            <table className="doli-table">
              <thead>
                <tr>
                  <th>Dernières commandes</th>
                  <th>Date</th>
                  <th>Statut</th>
                  <th className="doli-num">Total TTC</th>
                </tr>
              </thead>
              <tbody>
                {carte.commandes.map((c) => (
                  <tr key={c.id} className="doli-cliquable" onClick={() => onChoisir(`Commande ${c.ref}`)}>
                    <td>
                      {c.ref}
                      {c.refClient && <span className="doli-doux"> · n° {c.refClient}</span>}
                    </td>
                    <td>{jour(c.date)}</td>
                    <td>
                      <Statut texte={c.statut} ton={tonCommande(c)} />
                    </td>
                    <td className="doli-num">{euros(c.totalTtc)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      );
    case "commande": {
      const c = carte.commande;
      return (
        <div className="doli-carte">
          <div className="doli-carte-titre">
            <strong>
              📦 Commande {c.ref}
              {c.refClient && <span className="doli-doux"> · n° {c.refClient}</span>}
            </strong>
            <Statut texte={c.statut} ton={tonCommande(c)} />
          </div>
          <div className="doli-infos">
            <span>Date : {jour(c.date)}</span>
            <span>Total TTC : <strong>{euros(c.totalTtc)}</strong></span>
            {carte.client && (
              <button type="button" className="doli-lien" onClick={() => onOuvrirClient(carte.client!.id)}>
                👤 {carte.client.nom}
              </button>
            )}
          </div>
          {carte.client && <Coordonnees client={carte.client} />}
          <Lignes lignes={c.lignes} />
          {carte.factures.length === 0 ? (
            <p className="doli-doux">Pas encore de facture.</p>
          ) : (
            <div className="doli-factures">
              {carte.factures.map((f) => (
                <span key={f.id} className="doli-facture">
                  🧾 {f.ref} · {euros(f.totalTtc)}{" "}
                  <Statut texte={f.payee ? "Payée" : f.statut} ton={f.payee ? "vert" : "rouge"} /> <LienPdf facture={f} />
                </span>
              ))}
            </div>
          )}
        </div>
      );
    }
    case "facture":
      return <CarteFacture facture={carte.facture} client={carte.client} />;
    case "factures":
      return (
        <div className="doli-carte">
          {carte.client && (
            <div className="doli-carte-titre">
              <button type="button" className="doli-lien" onClick={() => onOuvrirClient(carte.client!.id)}>
                👤 {carte.client.nom}
              </button>
            </div>
          )}
          <table className="doli-table">
            <thead>
              <tr>
                <th>N° commande</th>
                <th>Facture</th>
                {carte.noms && <th>Client</th>}
                <th>Date</th>
                <th>Statut</th>
                <th>Préparateur</th>
                <th className="doli-num">Total TTC</th>
              </tr>
            </thead>
            <tbody>
              {carte.factures.map((f) => (
                <tr key={f.id} className="doli-cliquable" onClick={() => onChoisir(`Facture ${f.ref}`)}>
                  <td>
                    <strong>{f.idw || "—"}</strong>
                  </td>
                  <td className="doli-doux">{f.ref}</td>
                  {carte.noms && <td>{carte.noms[f.clientId] ?? "—"}</td>}
                  <td>{jour(f.date)}</td>
                  <td>
                    <Statut texte={f.payee ? "Payée" : f.statut} ton={f.payee ? "vert" : f.statut === "Brouillon" ? "gris" : "rouge"} />
                  </td>
                  <td>{f.preparateur || "—"}</td>
                  <td className="doli-num">{euros(f.totalTtc)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "commandes":
      return (
        <div className="doli-carte">
          <table className="doli-table">
            <thead>
              <tr>
                <th>Commande</th>
                <th>Client</th>
                <th>Date</th>
                <th>Statut</th>
                <th className="doli-num">Total TTC</th>
              </tr>
            </thead>
            <tbody>
              {carte.commandes.map((c) => (
                <tr key={c.id} className="doli-cliquable" onClick={() => onChoisir(`Commande ${c.ref}`)}>
                  <td>
                    <strong>{c.ref}</strong>
                  </td>
                  <td>{carte.noms[c.clientId] ?? "—"}</td>
                  <td>{jour(c.date)}</td>
                  <td>
                    <Statut texte={c.statut} ton={tonCommande(c)} />
                  </td>
                  <td className="doli-num">{euros(c.totalTtc)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "produits":
      return (
        <div className="doli-carte">
          <table className="doli-table">
            <thead>
              <tr>
                <th>Produit</th>
                <th>Réf.</th>
                <th className="doli-num">Prix TTC</th>
                <th className="doli-num">Stock</th>
              </tr>
            </thead>
            <tbody>
              {carte.produits.map((p: Produit) => (
                <tr key={p.id}>
                  <td>{p.libelle}</td>
                  <td className="doli-doux">{p.ref}</td>
                  <td className="doli-num">{euros(p.prixTtc)}</td>
                  <td className={`doli-num ${p.stock !== null && p.stock <= 0 ? "doli-rupture" : ""}`}>
                    {p.stock === null ? "—" : p.stock}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

/** Chat interne du poste conseillère pour interroger Dolibarr. */
export default function AssistantDolibarr({ onDeconnexion }: { onDeconnexion: () => void }) {
  const [messages, setMessages] = useState<Message[]>(() => memoire.messages);
  const [contexte, setContexte] = useState<Contexte>(() => memoire.contexte);
  const [saisie, setSaisie] = useState("");
  const [enCours, setEnCours] = useState(false);
  const [configure, setConfigure] = useState(true);
  const finRef = useRef<HTMLDivElement>(null);
  const champRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    // Anciens historiques enregistrés dans le navigateur : on les supprime.
    try {
      sessionStorage.removeItem("elyamaje-dolibarr-historique");
      sessionStorage.removeItem("elyamaje-dolibarr-historique-v2");
    } catch {
      /* stockage indisponible */
    }
    fetch("/api/conseillere/dolibarr")
      .then((r) => {
        if (r.status === 401) onDeconnexion();
        return r.ok ? r.json() : null;
      })
      .then((d: { configure?: boolean } | null) => d && setConfigure(!!d.configure))
      .catch(() => {});
  }, [onDeconnexion]);

  useEffect(() => {
    memoire = { messages: messages.slice(-60), contexte };
    finRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, contexte]);

  async function appeler(corps: object, question?: string) {
    if (enCours) return;
    setEnCours(true);
    if (question) setMessages((m) => [...m, { role: "conseillere", texte: question }]);
    const r = await fetch("/api/conseillere/dolibarr", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(corps),
    }).catch(() => null);
    setEnCours(false);
    if (r?.status === 401) return onDeconnexion();
    const d = (await r?.json().catch(() => null)) as (ReponseAssistant & { erreur?: string }) | null;
    if (!r?.ok || !d) {
      setMessages((m) => [...m, { role: "assistant", texte: `⚠️ ${d?.erreur ?? "Connexion au serveur impossible."}` }]);
      return;
    }
    setMessages((m) => [...m, { role: "assistant", texte: d.texte, cartes: d.cartes }]);
    if (d.contexte) setContexte(d.contexte);
  }

  function envoyer(texte: string) {
    const t = texte.trim();
    if (!t) return;
    setSaisie("");
    appeler({ message: t, contexte }, t);
  }

  function effacer() {
    setMessages([]);
    setContexte({});
  }

  return (
    <section className="doli">
      <div className="poste-conv-entete doli-entete">
        <span>🔎 Assistant Dolibarr</span>
        {messages.length > 0 && (
          <button type="button" className="poste-lien" onClick={effacer}>
            Effacer
          </button>
        )}
      </div>

      <div className="poste-fil doli-fil">
        {!configure && (
          <p className="poste-erreur">
            Dolibarr n&apos;est pas configuré : ajoutez <code>DOLIBARR_URL</code> et <code>DOLIBARR_API_KEY</code> dans le
            fichier .env, puis relancez l&apos;application.
          </p>
        )}
        {messages.length === 0 && (
          <div className="doli-accueil">
            <p>
              Écrivez votre demande avec vos mots : je cherche directement dans Dolibarr (clients, commandes, factures,
              produits et stocks). Pour commencer une phrase :
            </p>
            <div className="doli-exemples">
              {DEBUTS.map((e) => (
                <button
                  key={e}
                  type="button"
                  className="doli-choix"
                  onClick={() => (direct(e) ? envoyer(e) : (setSaisie(e), champRef.current?.focus()))}
                  disabled={enCours}
                >
                  {direct(e) ? (e.startsWith("Créer") ? `🆕 ${e}` : e) : `${e.trim()} …`}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m, i) => (
          <Fragment key={i}>
            <div className={`poste-msg ${m.role === "conseillere" ? "conseillere" : "doli-reponse"}`}>
              {m.role === "assistant" ? <Texte texte={m.texte} onChoisir={envoyer} /> : m.texte}
            </div>
            {m.cartes?.map((c, j) => (
              <CarteDolibarr
                key={j}
                carte={c}
                onChoisir={envoyer}
                onOuvrirClient={(id) => appeler({ clientId: id })}
                onReponse={(r) => {
                  setMessages((m) => [...m, { role: "assistant", texte: r.texte, cartes: r.cartes }]);
                  if (r.contexte) setContexte(r.contexte);
                }}
                onDeconnexion={onDeconnexion}
              />
            ))}
          </Fragment>
        ))}
        {enCours && <div className="poste-msg doli-reponse doli-attente">Recherche dans Dolibarr…</div>}
        <div ref={finRef} />
      </div>

      <form
        className="poste-saisie"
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
          placeholder="Votre demande : un client, une commande, une facture, un produit, « créer client colliship … » (Entrée pour envoyer, Maj+Entrée pour aller à la ligne)"
          rows={2}
          maxLength={1500}
        />
        <button type="submit" className="poste-bouton" disabled={enCours || !saisie.trim()}>
          Envoyer
        </button>
      </form>
    </section>
  );
}
