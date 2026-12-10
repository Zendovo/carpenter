import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { serve } from "@hono/node-server";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { getCookie, setCookie } from "hono/cookie";
import { openProjectFolder } from "./state/store.js";
import { missingFile, ProjectFileError, workspaceRoot } from "./state/project-files.js";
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

const { values } = parseArgs({
  options: {
    "serve-web": { type: "boolean" },
    workspace: { type: "string" },
    open: { type: "string" },
  },
});
if (values.workspace) process.env.CARPENTER_WORKSPACE = values.workspace;
const workspace = workspaceRoot();

const web = values["serve-web"] ?? false;
const dist = fileURLToPath(new URL("../../web/dist", import.meta.url));
let launchProjectId: string | undefined;
if (values.open) {
  try {
    const selected = realpathSync(values.open);
    const folder = basename(selected) === "deck.json" && lstatSync(selected).isFile() ? dirname(selected) : selected;
    launchProjectId = openProjectFolder(folder).id;
  } catch (error) {
    console.error(`Could not open ${values.open}: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
if (process.exitCode) process.exit();

let port = Number(process.env.PORT ?? 8787);
const token = randomUUID();
const cookie = web ? "carpenter_session" : "carpenter_dev_session";
const app = new Hono();

app.use("*", async (c, next) => {
  const allowed = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  if (!web) {
    allowed.add("127.0.0.1:5173");
    allowed.add("localhost:5173");
  }
  const host = c.req.header("host") ?? "";
  const origin = c.req.header("origin");
  const site = c.req.header("sec-fetch-site");
  if (!allowed.has(host) || (origin && origin !== `http://${host}`) || (site && !["same-origin", "none"].includes(site))) {
    return c.json({ error: "Carpenter only accepts requests from its local origin." }, 403);
  }
  c.header("x-frame-options", "DENY");
  c.header("cross-origin-resource-policy", "same-origin");
  await next();
});

app.get("/api/session", (c) => {
  setCookie(c, cookie, token, { httpOnly: true, sameSite: "Strict", path: "/api" });
  c.header("cache-control", "no-store");
  return c.json({ launchProjectId });
});

app.get("/api/health", (c) => c.json({ ok: true }));

app.use("/api/*", async (c, next) => {
  if (getCookie(c, cookie) !== token) return c.json({ error: "Reload Carpenter to reconnect to the local app." }, 401);
  c.header("cache-control", "no-store");
  await next();
});

const api = new Hono();
api.onError((error, c) => {
  if (error instanceof ProjectFileError) return c.json({ error: error.message }, error.status);
  if (missingFile(error)) return c.json({ error: "The selected file or folder could not be found." }, 404);
  console.error(error);
  return c.json({ error: "Could not access the local project files." }, 500);
});
api.route("/", projectRoutes);
api.route("/", slideRoutes);
api.route("/", opRoutes);
api.route("/", chatRoutes);
api.route("/", measureRoutes);
api.route("/", assetRoutes);
api.route("/", documentRoutes);
app.route("/api", api);
app.all("/api/*", (c) => c.json({ error: "Unknown Carpenter endpoint." }, 404));

if (web) app.get("*", serveStatic({ root: dist }));

serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, (info) => {
  port = info.port;
  console.log(`Carpenter on http://127.0.0.1:${port}`);
  console.log(`Workspace: ${workspace}`);
});
