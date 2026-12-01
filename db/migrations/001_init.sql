-- What the connector stores (docs/ARCHITECTURE.md, "Infrastructure"): invite keys, usage, scenes with their
-- briefs, and the missing-assets log. pg-boss keeps its job queue in its own schema.
CREATE EXTENSION IF NOT EXISTS pg_trgm;   -- typo-tolerant asset search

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
  brief JSONB NOT NULL,                   -- the saved brief (packages/schema/brief.ts)
  scene JSONB,                            -- last scene.json given to build_world
  status TEXT NOT NULL DEFAULT 'brief',   -- brief | building | built | testing | tested | published
  rounds INT NOT NULL DEFAULT 0,          -- test rounds so far
  last_build JSONB,                       -- build_world's result (warnings, fast checks)
  last_report JSONB,                      -- test_world's report
  last_test_passed BOOLEAN NOT NULL DEFAULT false,
  test_job_id TEXT,                       -- the running or last test job, so test_world can be called again for its result
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX scenes_key ON scenes (key_id, updated_at DESC);

-- Stand-ins and placeholders, so the catalogue grows where users ask.
CREATE TABLE missing_assets (
  id BIGSERIAL PRIMARY KEY,
  scene_id TEXT REFERENCES scenes,
  item TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
