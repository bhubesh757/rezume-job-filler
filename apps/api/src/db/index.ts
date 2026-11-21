// Database access for accounts and synced data. Production uses Postgres (DATABASE_URL);
// tests and local development without DATABASE_URL use PGlite (Postgres compiled to WASM, in-process).
import { SCHEMA_SQL } from "./schema.js";

export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Runs several statements with no parameters (migrations). */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

export async function connectPostgres(url: string): Promise<Db> {
  const { default: pg } = await import("pg");
  // Managed Postgres (Render, Neon) requires TLS; a localhost URL usually does not.
  const local = /@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url);
  const pool = new pg.Pool({ connectionString: url, max: 5, ssl: local ? undefined : { rejectUnauthorized: false } });
  return {
    query: async <T>(sql: string, params: unknown[] = []) => ({ rows: (await pool.query(sql, params)).rows as T[] }),
    exec: async (sql) => { await pool.query(sql); },
    close: () => pool.end(),
  };
}

/** In-process Postgres. `dataDir` keeps data between restarts (local dev); omit it for a throwaway database (tests). */
export async function connectPglite(dataDir?: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = dataDir ? new PGlite(dataDir) : new PGlite();
  return {
    query: async <T>(sql: string, params: unknown[] = []) => ({ rows: (await db.query<T>(sql, params)).rows }),
    exec: async (sql) => { await db.exec(sql); },
    close: () => db.close(),
  };
}

export async function migrate(db: Db): Promise<void> {
  await db.exec(SCHEMA_SQL);
}
