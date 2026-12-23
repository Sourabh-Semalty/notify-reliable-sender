import pg from "pg";
import { readFileSync } from "node:fs";

export const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://postgres:dev@127.0.0.1:5432/app";

export function makePool(max = 10) {
  return new pg.Pool({ connectionString: DATABASE_URL, max });
}

export async function migrate(pool: pg.Pool) {
  await pool.query(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
}
