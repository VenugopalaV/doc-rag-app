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
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_id_user_id
    ON documents(id, user_id);
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS document_chunks (
      id SERIAL PRIMARY KEY,
      document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      chunk_index INTEGER NOT NULL,
      content TEXT NOT NULL,
      embedding vector(${EMBEDDING_DIMENSIONS}),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      CONSTRAINT document_chunks_document_user_fk
        FOREIGN KEY (document_id, user_id)
        REFERENCES documents(id, user_id)
        ON DELETE CASCADE
    );
  `);

  await pool.query(`
    DO $$
    BEGIN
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
    CREATE INDEX IF NOT EXISTS idx_documents_user_id ON documents(user_id);
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_chunks_document_id ON document_chunks(document_id);
  `);
}