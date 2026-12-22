import Anthropic from "@anthropic-ai/sdk";
import { faireRepondreAgent } from "@/lib/agent";
import { PAS_COMPRIS, estReponseEchec, repondreSansIa } from "@/lib/agentSansIa";
import {
  MESSAGE_ATTENTE,
  MESSAGE_PROBLEME_SITE,
  MESSAGE_PROPOSITION_CONSEILLERE,
  TEXTE_BOUTON,
  accepteConseillere,
  insatisfaite,
  problemeSite,
  changerStatut,
  demandeConseillere,
  horairesOuverts,
  messageHorsHoraires,
  lireStatut,
  noterReponse,
} from "@/lib/conseillere";
import { notesConversation } from "@/lib/avis";
import { pool } from "@/lib/db";
import { modeAgent } from "@/lib/mode";
import {
  PROPOSITION_REMBOURSEMENT,
  ajouterPropositionRemboursement,
  demandeRetour,
  repondreSuivi,
  suiviConfigure,
} from "@/lib/suiviCommande";
import {
  assurerConversation,
  chargerHistorique,
  enregistrerMessages,
  versAffichage,
  type MessageApi,
} from "@/lib/conversations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LONGUEUR_MAX = 2000;
const MESSAGES_MAX_PAR_CONVERSATION = 200;

/** GET /api/chat?conversationId=… : réaffiche une conversation existante. */
export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("conversationId") ?? "";
  if (!UUID.test(id)) return Response.json({ messages: [] });
  const historique = await chargerHistorique(id);
  const { statut } = await lireStatut(id);
  const notes = await notesConversation(id);
  // Début de la conversation (affiché en haut du chat).
  const { rows } = await pool.query<{ cree_le: Date }>("SELECT cree_le FROM conversations WHERE id = $1", [id]);
  const debut = rows[0]?.cree_le?.toISOString() ?? null;
  return Response.json({ messages: versAffichage(historique), statut, notes, debut });
}

/** POST /api/chat : envoie un message et reçoit la réponse en flux continu. */
export async function POST(req: Request) {
  let corps: { conversationId?: unknown; message?: unknown };
  try {
    corps = await req.json();
  } catch {
    return Response.json({ erreur: "Requête invalide." }, { status: 400 });
  }

  const conversationId = typeof corps.conversationId === "string" ? corps.conversationId : "";
  const message = typeof corps.message === "string" ? corps.message.trim() : "";
  if (!UUID.test(conversationId)) {
    return Response.json({ erreur: "Identifiant de conversation invalide." }, { status: 400 });
  }
  if (!message) return Response.json({ erreur: "Message vide." }, { status: 400 });
  if (message.length > LONGUEUR_MAX) {
    return Response.json({ erreur: `Message trop long (${LONGUEUR_MAX} caractères maximum).` }, { status: 400 });
  }

  await assurerConversation(conversationId);
  const historique = await chargerHistorique(conversationId);
  if (historique.length >= MESSAGES_MAX_PAR_CONVERSATION) {
    return Response.json(
      { erreur: "Cette conversation est très longue : merci d'en démarrer une nouvelle." },
      { status: 409 },
    );
  }

  const messageClient: MessageApi = { role: "user", content: message };
  await enregistrerMessages(conversationId, [messageClient]);

  // Poste conseillère : une conseillère a la main (ou est attendue) → l'assistante se tait.
  const etat = await lireStatut(conversationId);
  const entetesTexte = (statut: string) => ({
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-cache",
    "X-Statut": statut,
  });
  if (etat.statut === "attente" || etat.statut === "conseillere") {
    return new Response("", { headers: entetesTexte(etat.statut) });
  }
  // « Je veux parler à quelqu'un », ou « oui » juste après « voulez-vous parler à une conseillère ? ».
  const derniereReponse = versAffichage(historique).filter((m) => m.role === "assistant").at(-1)?.texte;
  if (demandeConseillere(message) || accepteConseillere(message, derniereReponse)) {
    const texte = horairesOuverts() ? MESSAGE_ATTENTE : messageHorsHoraires();
    await changerStatut(conversationId, "attente");
    await enregistrerMessages(conversationId, [{ role: "assistant", content: [{ type: "text", text: texte }] }]);
    return new Response(texte, { headers: entetesTexte("attente") });
  }
  if (etat.statut === "close") await changerStatut(conversationId, "assistant");
  // « Je ne trouve pas de solution à ma demande », « ça ne m'aide pas »… : on propose une conseillère.
  // « Je n'arrive pas à payer », « problème avec mon compte »… : une conseillère directement.
  if (insatisfaite(message) || problemeSite(message)) {
    const texte = insatisfaite(message) ? MESSAGE_PROPOSITION_CONSEILLERE : MESSAGE_PROBLEME_SITE;
    await enregistrerMessages(conversationId, [{ role: "assistant", content: [{ type: "text", text: texte }] }]);
    return new Response(texte, { headers: entetesTexte("assistant") });
  }
  // Suivi de commande : numéro, e-mail et code postal, puis appel au backend « preparation ».
  const suivi = await repondreSuivi(message, conversationId);
  if (suivi && "transmettre" in suivi) {
    // Produit manquant / endommagé : le message de la cliente (n° de commande + produits) part à la conseillère.
    const texte = horairesOuverts() ? MESSAGE_ATTENTE : messageHorsHoraires();
    await changerStatut(conversationId, "attente");
    await enregistrerMessages(conversationId, [{ role: "assistant", content: [{ type: "text", text: texte }] }]);
    return new Response(texte, { headers: entetesTexte("attente") });
  }
  if (suivi) {
    await enregistrerMessages(conversationId, [{ role: "assistant", content: [{ type: "text", text: suivi.texte }] }]);
    return new Response(suivi.texte, { headers: entetesTexte("assistant") });
  }

  const mode = modeAgent();
  // « Je veux renvoyer / retourner ma commande » : on propose aussi le parcours de remboursement.
  const proposerRemboursement = suiviConfigure() && demandeRetour(message);
  const encodeur = new TextEncoder();
  const flux = new ReadableStream<Uint8Array>({
    async start(controleur) {
      let texteEnvoye = false;
      const envoyer = (t: string) => {
        texteEnvoye = true;
        controleur.enqueue(encodeur.encode(t));
      };
      // Mode sans IA : réponse tirée directement de la FAQ.
      const repondreDepuisFaq = async () => {
        // Messages précédents du client, pour comprendre les questions de suite.
        const precedents = versAffichage(historique)
          .filter((m) => m.role === "user")
          .map((m) => m.texte)
          .slice(-2);
        let texte = await repondreSansIa(message, conversationId, precedents);
        // Deux réponses ratées d'affilée : on propose une conseillère.
        const echecs = await noterReponse(conversationId, estReponseEchec(texte));
        // (Sauf si la réponse propose déjà la conseillère.)
        if (echecs >= 2 && !texte.includes(TEXTE_BOUTON) && texte !== PAS_COMPRIS) {
          texte +=
            "\n\nJe ne parviens pas à vous répondre précisément. Voulez-vous échanger avec une conseillère ?\n▸ " +
            TEXTE_BOUTON;
        }
        if (proposerRemboursement) texte = ajouterPropositionRemboursement(texte);
        envoyer(texte);
        await enregistrerMessages(conversationId, [
          { role: "assistant", content: [{ type: "text", text: texte }] },
        ]);
      };

      try {
        if (mode === "sans-ia") {
          await repondreDepuisFaq();
          return;
        }
        const nouveaux = await faireRepondreAgent([...historique, messageClient], conversationId, envoyer);
        await enregistrerMessages(conversationId, nouveaux);
        if (proposerRemboursement) {
          const ajout = "\n\n" + PROPOSITION_REMBOURSEMENT;
          envoyer(ajout);
          await enregistrerMessages(conversationId, [{ role: "assistant", content: [{ type: "text", text: ajout.trim() }] }]);
        }
      } catch (e) {
        // Si l'IA échoue avant d'avoir écrit quoi que ce soit, on bascule sur la FAQ.
        if (!texteEnvoye) {
          console.error("[chat] IA indisponible, bascule sur le mode sans IA :", e instanceof Error ? e.message : e);
          try {
            await repondreDepuisFaq();
            return;
          } catch (e2) {
            console.error("[chat] Mode sans IA en échec :", e2);
          }
        }
        if (e instanceof Anthropic.AuthenticationError) {
          console.error("[chat] Clé API Anthropic invalide ou absente.");
        } else if (e instanceof Anthropic.RateLimitError) {
          console.error("[chat] Limite de requêtes Anthropic atteinte.");
        } else if (e instanceof Anthropic.APIError) {
          console.error(`[chat] Erreur API ${e.status} :`, e.message);
        } else {
          console.error("[chat] Erreur :", e);
        }
        envoyer(
          (texteEnvoye ? "\n\n" : "") +
            "Désolée, un problème technique m'empêche de répondre pour le moment. Réessayez dans un instant ou appelez-nous au 04 91 84 77 50.",
        );
      } finally {
        controleur.close();
      }
    },
  });

  return new Response(flux, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
      "X-Agent-Mode": mode,
      "X-Statut": "assistant",
    },
  });
}
