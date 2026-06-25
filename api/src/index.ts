import { Pool } from "pg";

import { buildApp } from "./app.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL environment variable must be set");
}

const port = Number(process.env.PORT ?? "3000");
const pool = new Pool({ connectionString: databaseUrl });
const app = buildApp(pool);

app.addHook("onClose", async () => {
  await pool.end();
});

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down");
  await app.close();
  process.exit(0);
};

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

await app.listen({
  host: "0.0.0.0",
  port,
});
