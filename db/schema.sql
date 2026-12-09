-- Schéma de la base de l'agent IA Elyamaje.
-- Exécuté à chaque démarrage : toutes les instructions sont idempotentes.

-- Base de connaissances (importée depuis donnees/faq-elyamaje.md)
CREATE TABLE IF NOT EXISTS faq_entries (
  id           SERIAL PRIMARY KEY,
  ordre        INTEGER     NOT NULL,
  section      TEXT        NOT NULL,
  question     TEXT        NOT NULL,
  formulations TEXT        NOT NULL DEFAULT '',
  reponse      TEXT        NOT NULL,
  importe_le   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Une conversation = une fenêtre de chat d'un visiteur
CREATE TABLE IF NOT EXISTS conversations (
  id       UUID        PRIMARY KEY,
  cree_le  TIMESTAMPTZ NOT NULL DEFAULT now(),
  maj_le   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Messages au format de l'API Claude (contenu JSON conservé tel quel)
CREATE TABLE IF NOT EXISTS messages (
  id              BIGSERIAL   PRIMARY KEY,
  conversation_id UUID        NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role            TEXT        NOT NULL CHECK (role IN ('user', 'assistant')),
  contenu         JSONB       NOT NULL,
  cree_le         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_conversation_idx ON messages (conversation_id, id);

-- Journal des questions auxquelles l'agent n'a pas su répondre
CREATE TABLE IF NOT EXISTS questions_sans_reponse (
  id              BIGSERIAL   PRIMARY KEY,
  conversation_id UUID        REFERENCES conversations(id) ON DELETE SET NULL,
  question        TEXT        NOT NULL,
  cree_le         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Demandes transmises à un humain (SAV, formation, réclamation…)
CREATE TABLE IF NOT EXISTS demandes_humain (
  id              BIGSERIAL   PRIMARY KEY,
  conversation_id UUID        REFERENCES conversations(id) ON DELETE SET NULL,
  motif           TEXT        NOT NULL,
  resume          TEXT        NOT NULL,
  contact         TEXT        NOT NULL DEFAULT '',
  statut          TEXT        NOT NULL DEFAULT 'nouvelle',
  cree_le         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Poste conseillère : qui a la main sur la conversation
--   assistant   : l'assistante automatique répond
--   attente     : la cliente a demandé une conseillère
--   conseillere : une conseillère répond (l'assistante se tait)
--   close       : clôturée par la conseillère (l'assistante reprend au prochain message)
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS statut      TEXT        NOT NULL DEFAULT 'assistant';
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS conseillere TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS echecs      INTEGER     NOT NULL DEFAULT 0;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS demande_le  TIMESTAMPTZ;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS vu_le       TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS conversations_statut_idx ON conversations (statut);

-- Suivi de commande : informations déjà données par la cliente pendant le dialogue
--   { "etape": "numero" | "email" | "cp", "numero": "...", "email": "...", "essais": 0 }
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS suivi JSONB;

-- Demande de remboursement : fichiers envoyés par la cliente dans le chat
--   type « photo » : photos des produits renvoyés
--   type « preuve » : preuve d'envoi du retour (récépissé de dépôt / bordereau La Poste)
-- Supprimés automatiquement au bout de 3 mois.
-- Note (1 à 5 étoiles) donnée par la cliente à la fin d'un échange avec une conseillère.
-- Une ligne est créée quand la conseillère clôture ou rend la main ; « note » reste vide tant que
-- la cliente n'a pas cliqué sur les étoiles.
CREATE TABLE IF NOT EXISTS avis_conseillere (
  id              BIGSERIAL   PRIMARY KEY,
  conversation_id UUID        NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  conseillere     TEXT        NOT NULL,
  note            SMALLINT    CHECK (note BETWEEN 1 AND 5),
  cree_le         TIMESTAMPTZ NOT NULL DEFAULT now(),
  note_le         TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS avis_conseillere_conversation_idx ON avis_conseillere (conversation_id);

CREATE TABLE IF NOT EXISTS pieces_jointes (
  id              BIGSERIAL   PRIMARY KEY,
  conversation_id UUID        NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  type            TEXT        NOT NULL CHECK (type IN ('photo', 'preuve')),
  nom             TEXT        NOT NULL,
  mime            TEXT        NOT NULL,
  taille          INTEGER     NOT NULL,
  contenu         BYTEA       NOT NULL,
  cree_le         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pieces_jointes_conversation_idx ON pieces_jointes (conversation_id);
DELETE FROM pieces_jointes WHERE cree_le < now() - interval '3 months';
