import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

export const DEFAULT_DATABASE_URL = "postgres://cortex:cortex@localhost:5432/cortex_ai";

export interface DatabaseClient {
  query<T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<T>>;
}

export interface Database extends DatabaseClient {
  transaction<T>(callback: (client: DatabaseClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function createDatabase(connectionString = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL): Database {
  if (!connectionString) {
    throw new Error("DATABASE_URL is required for the API database connection.");
  }

  const pool = new Pool({ connectionString });

  return {
    query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) =>
      pool.query<T>(text, values),
    transaction: async <T>(callback: (client: DatabaseClient) => Promise<T>) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await callback(client);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await rollback(client);
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end()
  };
}

async function rollback(client: PoolClient) {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Keep the original transaction error as the useful failure.
  }
}
