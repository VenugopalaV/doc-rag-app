import { Pool } from "pg";
import { EMBEDDING_DIMENSIONS, env } from "../config/env";

export const pool = new Pool({
  connectionString: env.databaseUrl,
});

export async function initDb(): Promise<void> {
  await pool.query(`CREATE EXTENSION IF NOT EXISTS vector;`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS documents (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      file_name TEXT NOT NULL,
      content_hash TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      logical_name TEXT,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      superseded_at TIMESTAMPTZ,
      summary TEXT,
      suggested_questions JSONB,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await pool.query(`
    ALTER TABLE documents
      ADD COLUMN IF NOT EXISTS content_hash TEXT,
      ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS logical_name TEXT,
      ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS superseded_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS summary TEXT,
      ADD COLUMN IF NOT EXISTS suggested_questions JSONB;
  `);

  await pool.query(`
    WITH legacy_documents AS (
      SELECT id,
             LOWER(BTRIM(file_name)) AS logical_name,
             ROW_NUMBER() OVER (
               PARTITION BY user_id, LOWER(BTRIM(file_name))
               ORDER BY created_at ASC, id ASC
             ) AS version,
             COUNT(*) OVER (
               PARTITION BY user_id, LOWER(BTRIM(file_name))
             ) AS version_count
      FROM documents
      WHERE logical_name IS NULL
    )
    UPDATE documents AS d
    SET logical_name = legacy_documents.logical_name,
        version = legacy_documents.version,
        is_active = legacy_documents.version = legacy_documents.version_count,
        superseded_at = CASE
          WHEN legacy_documents.version < legacy_documents.version_count
            THEN COALESCE(d.superseded_at, d.created_at, NOW())
          ELSE NULL
        END
    FROM legacy_documents
    WHERE d.id = legacy_documents.id;
  `);
  await pool.query(`
    ALTER TABLE documents
      ALTER COLUMN logical_name SET NOT NULL;
  `);

  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_id_user_id
    ON documents(id, user_id);
  `);
  await pool.query(`
    DROP INDEX IF EXISTS idx_documents_user_content_hash;
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_user_active_content_hash
    ON documents(user_id, content_hash)
    WHERE content_hash IS NOT NULL AND is_active = TRUE;
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_user_logical_active
    ON documents(user_id, logical_name)
    WHERE is_active = TRUE;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS document_chunks (
      id SERIAL PRIMARY KEY,
      document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      chunk_index INTEGER NOT NULL,
      content TEXT NOT NULL,
      embedding vector(${EMBEDDING_DIMENSIONS}),
      page_number INTEGER,
      section_title TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      CONSTRAINT document_chunks_document_user_fk
        FOREIGN KEY (document_id, user_id)
        REFERENCES documents(id, user_id)
        ON DELETE CASCADE
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS chat_sessions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL DEFAULT 'New chat',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (id, user_id)
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS chat_messages (
      id SERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      sources JSONB NOT NULL DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT chat_messages_session_user_fk
        FOREIGN KEY (session_id, user_id)
        REFERENCES chat_sessions(id, user_id)
        ON DELETE CASCADE
    );
  `);

  await pool.query(`
    ALTER TABLE document_chunks
      ADD COLUMN IF NOT EXISTS page_number INTEGER,
      ADD COLUMN IF NOT EXISTS section_title TEXT;
  `);

  await pool.query(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'document_chunks_document_user_fk'
          AND conrelid = 'document_chunks'::regclass
          AND confdeltype <> 'c'
      ) THEN
        ALTER TABLE document_chunks
          DROP CONSTRAINT document_chunks_document_user_fk;
      END IF;

      IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'document_chunks_document_user_fk'
          AND conrelid = 'document_chunks'::regclass
      ) THEN
        ALTER TABLE document_chunks
          ADD CONSTRAINT document_chunks_document_user_fk
          FOREIGN KEY (document_id, user_id)
          REFERENCES documents(id, user_id)
          ON DELETE CASCADE;
      END IF;
    END
    $$;
  `);
  await pool.query(`
    DO $$
    DECLARE
      chunk_document_id_att SMALLINT;
      documents_id_att SMALLINT;
      has_cascade BOOLEAN := FALSE;
      existing_fk RECORD;
    BEGIN
      SELECT attnum INTO chunk_document_id_att
      FROM pg_attribute
      WHERE attrelid = 'document_chunks'::regclass
        AND attname = 'document_id'
        AND NOT attisdropped;

      SELECT attnum INTO documents_id_att
      FROM pg_attribute
      WHERE attrelid = 'documents'::regclass
        AND attname = 'id'
        AND NOT attisdropped;

      FOR existing_fk IN
        SELECT conname, confdeltype
        FROM pg_constraint
        WHERE conrelid = 'document_chunks'::regclass
          AND confrelid = 'documents'::regclass
          AND contype = 'f'
          AND conkey = ARRAY[chunk_document_id_att]::smallint[]
          AND confkey = ARRAY[documents_id_att]::smallint[]
      LOOP
        IF existing_fk.confdeltype = 'c' THEN
          has_cascade := TRUE;
        ELSE
          EXECUTE format(
            'ALTER TABLE document_chunks DROP CONSTRAINT %I',
            existing_fk.conname
          );
        END IF;
      END LOOP;

      IF NOT has_cascade THEN
        ALTER TABLE document_chunks
          ADD CONSTRAINT document_chunks_document_id_fk
          FOREIGN KEY (document_id)
          REFERENCES documents(id)
          ON DELETE CASCADE;
      END IF;
    END
    $$;
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_documents_user_id ON documents(user_id);
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_documents_user_active
    ON documents(user_id, is_active);
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_chunks_document_id ON document_chunks(document_id);
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_chunks_user_document_id
    ON document_chunks(user_id, document_id);
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_chat_sessions_user_updated
    ON chat_sessions(user_id, updated_at DESC);
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_chat_messages_session_user_id
    ON chat_messages(session_id, user_id, id);
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_document_chunks_embedding_hnsw
    ON document_chunks USING hnsw (embedding vector_cosine_ops);
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_chunks_content_fts
    ON document_chunks USING GIN (to_tsvector('english', content));
  `);
}