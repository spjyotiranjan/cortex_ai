import { readdir, readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import pg from "pg";
import { loadServiceEnv, repoRoot } from "./env-loader.mjs";

const { Pool } = pg;
const env = loadServiceEnv("apps/api");
const databaseUrl = env.DATABASE_URL ?? "postgres://cortex:cortex@localhost:5432/cortex_ai";

if (!databaseUrl) {
  console.error("DATABASE_URL is required to run migrations.");
  process.exit(1);
}

const migrationsDir = resolve(repoRoot, "infra", "postgres", "migrations");
const pool = new Pool({ connectionString: databaseUrl });

async function ensureMigrationTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
}

async function appliedMigrations(client) {
  const result = await client.query("SELECT id FROM schema_migrations");
  return new Set(result.rows.map((row) => row.id));
}

async function runMigration(client, migrationId, sql) {
  await client.query("BEGIN");
  try {
    await client.query(sql);
    await client.query("INSERT INTO schema_migrations (id) VALUES ($1)", [migrationId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function main() {
  const client = await pool.connect();
  try {
    await ensureMigrationTable(client);
    const applied = await appliedMigrations(client);
    const files = (await readdir(migrationsDir)).filter((file) => file.endsWith(".sql")).sort();

    for (const file of files) {
      const migrationId = basename(file, ".sql");
      if (applied.has(migrationId)) {
        console.log(`Skipping ${migrationId}`);
        continue;
      }

      const sql = await readFile(resolve(migrationsDir, file), "utf8");
      await runMigration(client, migrationId, sql);
      console.log(`Applied ${migrationId}`);
    }
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
