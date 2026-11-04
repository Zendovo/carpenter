import { serve } from "@hono/node-server";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { logger } from "hono/logger";
import { projectRoutes } from "./routes/projects.js";
import { slideRoutes } from "./routes/slides.js";
import { opRoutes } from "./routes/ops.js";
import { chatRoutes } from "./routes/chat.js";
import { measureRoutes } from "./routes/measure.js";
import { assetRoutes } from "./routes/assets.js";
import { documentRoutes } from "./routes/documents.js";

/** Minimal .env loader (repo root); real env always wins. */
function loadDotEnv(): void {
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
  try {
    for (const line of readFileSync(join(root, ".env"), "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && m[1] && m[2] !== undefined && process.env[m[1]] === undefined) {
        process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
      }
    }
  } catch {
    /* no .env — fine */
  }
}
loadDotEnv();

const api = new Hono();
api.get("/health", (c) => c.json({ ok: true }));
api.route("/", projectRoutes);
api.route("/", slideRoutes);
api.route("/", opRoutes);
api.route("/", chatRoutes);
api.route("/", measureRoutes);
api.route("/", assetRoutes);
api.route("/", documentRoutes);

const app = new Hono();
app.use(logger());
app.route("/api", api);

const port = Number(process.env.PORT ?? 8787);
serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Carpenter server on http://localhost:${info.port}`);
});
