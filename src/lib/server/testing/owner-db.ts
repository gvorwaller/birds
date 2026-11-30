/**
 * Test-only: a connection as the table OWNER (birds_owner), for cleanup the
 * app role is deliberately not allowed to do — e.g. deleting a test's own
 * `signup_links` rows (td-4acf1a: birds_app has no DELETE there).
 *
 * Refuses unless BIRDS_ENV=test in `.env.test` and the resolved destination
 * is exactly the dedicated test cluster (127.0.0.1:15436/birds_test), checked
 * before any connection is opened. Never used by production code.
 */
import { readFileSync } from "node:fs";
import pg from "pg";

export async function withOwnerDb<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const raw = readFileSync(new URL("../../../../.env.test", import.meta.url), "utf8");
  const env: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].replace(/^"|"$/g, "");
  }
  const host = env.PGHOST;
  const port = Number(env.PGPORT);
  const database = env.PGDATABASE;
  if (env.BIRDS_ENV !== "test" || host !== "127.0.0.1" || port !== 15436 || database !== "birds_test") {
    throw new Error("withOwnerDb: only for the dedicated birds_test cluster on 127.0.0.1:15436 with BIRDS_ENV=test.");
  }
  if (!env.MIGRATION_PGUSER || !env.MIGRATION_PGPASSWORD) {
    throw new Error("withOwnerDb: .env.test lacks MIGRATION_PGUSER / MIGRATION_PGPASSWORD.");
  }
  const client = new pg.Client({ host, port, database, user: env.MIGRATION_PGUSER, password: env.MIGRATION_PGPASSWORD });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}
