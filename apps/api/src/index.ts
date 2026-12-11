import cors from "cors";
import express from "express";
import { env } from "./config/env";
import { initDb, pool } from "./db/pool";

const app = express();

app.use(cors({ origin: env.frontendUrl }));
app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

async function start(): Promise<void> {
  await initDb();
  app.listen(env.port, () => {
    console.log(`API listening on http://localhost:${env.port}`);
  });
}

void start().catch(async (error: unknown) => {
  console.error("Failed to start API", error);
  await pool.end();
  process.exitCode = 1;
});
