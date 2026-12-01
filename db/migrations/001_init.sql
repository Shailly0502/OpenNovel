-- Book brain (docs/ARCHITECTURE.md, "Book brain") plus what the connector stores: scenes, keys, usage,
-- and the missing-assets log.
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE books (
  id BIGINT PRIMARY KEY,                  -- gutenbergId
  title TEXT, author TEXT,
  indexed_at TIMESTAMPTZ                  -- NULL while indexing
);
CREATE TABLE paragraphs (
  book_id BIGINT REFERENCES books, id TEXT, chapter TEXT, position REAL, text TEXT,
  PRIMARY KEY (book_id, id)
);
CREATE TABLE chunks (
  book_id BIGINT REFERENCES books, id TEXT, first_par TEXT, last_par TEXT, position REAL, text TEXT,
  par_ids TEXT[] NOT NULL,                -- the paragraphs this chunk holds, in order
  tsv TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', text)) STORED,
  embedding VECTOR(384),
  PRIMARY KEY (book_id, id)
);
CREATE INDEX chunks_tsv ON chunks USING GIN (tsv);
CREATE INDEX chunks_emb ON chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX chunks_pos ON chunks (book_id, position);

-- Invite keys: the bearer token is stored hashed; the daily build quota lives on the key.
CREATE TABLE keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,          -- sha256 hex of the bearer token
  daily_builds INT NOT NULL DEFAULT 20,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE usage (
  key_id TEXT REFERENCES keys, day DATE NOT NULL, builds INT NOT NULL DEFAULT 0,
  PRIMARY KEY (key_id, day)
);

-- Everything about a scene, so a user can resume in a new chat (get_scene).
CREATE TABLE scenes (
  id TEXT PRIMARY KEY,                    -- scn_xxxxx
  key_id TEXT REFERENCES keys,
  book_id BIGINT REFERENCES books,
  canon JSONB NOT NULL,
  scene JSONB,                            -- last scene.json given to build_world
  status TEXT NOT NULL DEFAULT 'canon',   -- canon | building | built | testing | tested | published | failed
  rounds INT NOT NULL DEFAULT 0,          -- test rounds so far
  last_build JSONB,                       -- build_world's result (warnings, geometry checks)
  last_report JSONB,                      -- test_world's report
  last_test_passed BOOLEAN NOT NULL DEFAULT false,
  test_job_id TEXT,                       -- the running or last test job, so test_world can be called again for its result
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX scenes_key ON scenes (key_id, updated_at DESC);

-- Stand-ins, placeholders and omissions, so the catalogue grows where readers ask.
CREATE TABLE missing_assets (
  id BIGSERIAL PRIMARY KEY,
  scene_id TEXT REFERENCES scenes,
  item TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
