-- Use pgvector when the host supports it; otherwise keep real[] + cosine in application code.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
    CREATE EXTENSION IF NOT EXISTS vector;
    ALTER TABLE doc_chunks ADD COLUMN IF NOT EXISTS embedding_vec vector(64);
  END IF;
END $$;
