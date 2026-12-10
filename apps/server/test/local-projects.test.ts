import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, statSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { findChrome } from "../src/visual/screenshot.js";

const entrypoint = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const pdf = fileURLToPath(new URL("fixtures/research-paper.pdf", import.meta.url));
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/R8AAAAASUVORK5CYII=",
  "base64",
);

async function start(t: TestContext, profile: string, workspace: string, open?: string) {
  const child = spawn(process.execPath, ["--import", "tsx", entrypoint, "--workspace", workspace, ...(open ? ["--open", open] : [])], {
    cwd: repo,
    env: { ...process.env, PORT: "0", CARPENTER_HOME: profile, AGENT_PROVIDER: "demo" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  };
  t.after(stop);
  let output = "";
  const origin = await new Promise<string>((resolve, reject) => {
    child.stdout.on("data", (buf) => {
      output += buf.toString();
      const match = /Carpenter on (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if (match) resolve(match[1]!);
    });
    child.stderr.on("data", (buf) => { output += buf.toString(); });
    void exited.then(() => reject(new Error(output)));
  });

  const session = await fetch(`${origin}/api/session`);
  assert.equal(session.status, 200);
  const cookie = session.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const { launchProjectId } = await session.json() as { launchProjectId?: string };
  async function request(path: string, method = "GET", data?: unknown, headers?: HeadersInit) {
    return fetch(`${origin}/api${path}`, {
      method,
      headers: { cookie, ...headers, ...(data === undefined ? {} : { "content-type": "application/json" }) },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
  }
  async function json(path: string, method = "GET", data?: unknown, status = 200) {
    const result = await request(path, method, data);
    const body = await result.json();
    assert.equal(result.status, status, JSON.stringify(body));
    return body;
  }
  return { origin, launchProjectId, request, json, stop };
}

test("local projects open in place, survive moves, and protect external edits", { timeout: 20_000 }, async (t) => {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "carpenter-local-projects-")));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const workspace = join(sandbox, "workspace");
  const profile = join(sandbox, "profile");
  const outside = join(sandbox, "outside");
  mkdirSync(workspace);
  mkdirSync(outside);
  writeFileSync(join(outside, "outside.png"), png);
  symlinkSync(outside, join(workspace, "shortcut"), "dir");

  const first = await start(t, profile, workspace);
  assert.equal((await fetch(`${first.origin}/api/projects`)).status, 401);
  assert.equal((await first.request("/projects", "GET", undefined, { origin: "http://127.0.0.1:8000" })).status, 403);
  assert.deepEqual(await first.json("/projects"), []);
  assert.deepEqual((await first.json("/workspace")).folders, []);
  await first.json("/projects/open", "POST", { path: "shortcut" }, 400);
  await first.json("/projects", "POST", { path: "../outside/escape" }, 400);

  const project = await first.json("/projects", "POST", { path: "Board deck", title: "Board deck" }, 201);
  const endpoint = `/projects/${project.id}`;
  const folder = join(workspace, "Board deck");
  const manifest = join(folder, "deck.json");
  assert.equal(project.folder, folder);
  assert.ok(existsSync(manifest));
  assert.ok(!existsSync(join(profile, "projects", project.id, "deck.json")));
  await first.json("/projects", "POST", { path: "Board deck" }, 409);

  mkdirSync(join(folder, "research"));
  writeFileSync(join(folder, "research", "hero.png"), png);
  copyFileSync(pdf, join(folder, "research", "source.pdf"));
  symlinkSync(join(outside, "outside.png"), join(folder, "alias.png"));
  assert.deepEqual((await first.json(`${endpoint}/files`)).files, []);
  assert.deepEqual((await first.json(`${endpoint}/files?path=research`)).files, [
    { name: "hero.png", kind: "image" }, { name: "source.pdf", kind: "pdf" },
  ]);
  await first.json(`${endpoint}/assets`, "POST", { path: "alias.png" }, 400);
  const image = await first.json(`${endpoint}/assets`, "POST", { path: "research/hero.png" }, 201);
  assert.equal(image.src, "research/hero.png");
  const slide = project.manifest.slides[0];
  const mutation = await first.json(`${endpoint}/slides/${slide.id}`, "PATCH", { ops: [{
    op: "add", path: "/elements/-", value: {
      id: "hero", type: "image", src: image.src, box: { x: 900, y: 65, w: 100, h: 100 },
    },
  }] });
  assert.equal(mutation.applied, true);
  const doc = await first.json(`${endpoint}/documents`, "POST", { path: "research/source.pdf" }, 201);
  assert.ok(doc.pages > 0);

  const external = JSON.parse(readFileSync(manifest, "utf8"));
  external.title = "Changed externally";
  writeFileSync(manifest, JSON.stringify(external));
  const conflict = await first.json(endpoint, "PATCH", { title: "My unsaved title" }, 422);
  assert.equal(conflict.diagnostics[0].code, "PROJECT_SAVE_FAILED");
  assert.equal(JSON.parse(readFileSync(manifest, "utf8")).title, "Changed externally");
  const copy = await first.json(`${endpoint}/copy`, "POST", { path: "Board copy" }, 201);
  assert.equal(copy.manifest.title, "My unsaved title");
  assert.deepEqual(readFileSync(join(copy.folder, "research", "hero.png")), png);
  assert.equal(copy.documents[0].id, doc.id);
  const reloaded = await first.json(`${endpoint}/reload`, "POST");
  assert.equal(reloaded.manifest.title, "Changed externally");
  assert.equal(reloaded.saveError, null);
  await first.stop();

  const moved = join(workspace, "Moved deck");
  renameSync(folder, moved);
  const next = await start(t, profile, workspace);
  const recents = await next.json("/projects");
  assert.equal(recents.find((item: { id: string }) => item.id === project.id).missing, true);
  const located = await next.json("/projects/open", "POST", { path: "Moved deck", relocateId: project.id });
  assert.equal(located.id, project.id);
  assert.equal(located.manifest.title, "Changed externally");
  assert.equal(located.documents[0].id, doc.id);
  assert.equal((await next.request(`${endpoint}/asset?src=research%2Fhero.png`)).status, 200);
  assert.equal((await next.request(`${endpoint}/documents/${doc.id}/file`)).status, 200);
  assert.equal((await next.request(`${endpoint}/export`, "POST")).status, 200);

  const collection = join(workspace, "Existing materials");
  mkdirSync(collection);
  writeFileSync(join(collection, "existing.png"), png);
  const initialized = await next.json("/projects", "POST", {
    path: "Existing materials", title: "Existing materials", useExistingFolder: true,
  }, 201);
  assert.equal(initialized.folder, collection);
  assert.deepEqual(readFileSync(join(collection, "existing.png")), png);
  await next.json("/projects", "POST", { path: "Existing materials", useExistingFolder: true }, 409);

  const managed = await next.json("/projects", "POST", { title: "Managed deck" }, 201);
  assert.equal(managed.managed, true);
  const migrated = await next.json(`/projects/${managed.id}/copy`, "POST", { path: "Managed copy" }, 201);
  assert.equal(migrated.managed, false);
  assert.equal(migrated.manifest.title, "Managed deck");
  assert.ok(existsSync(join(profile, "projects", managed.id, "deck.json")));

  await next.json("/workspace/location", "POST", { path: "relative" }, 400);
  await next.json("/workspace?location=unknown", "GET", undefined, 404);
  const selected = await next.json("/workspace/location", "POST", { path: outside }, 201);
  assert.equal(selected.root, outside);
  assert.deepEqual((await next.json(`/workspace?location=${selected.id}`)).folders, []);
  assert.equal((await next.json("/workspace")).root, workspace);
  await next.json("/projects/open", "POST", { path: "../workspace", location: selected.id }, 400);
  const outsideCopy = await next.json(`${endpoint}/copy`, "POST", { path: "Outside copy", location: selected.id }, 201);
  assert.equal(outsideCopy.folder, join(outside, "Outside copy"));
  const picked = await next.json("/projects/open", "POST", { path: "Outside copy", location: selected.id });
  assert.equal(picked.id, outsideCopy.id);

  const split = join(workspace, "CLI deck");
  mkdirSync(split);
  writeFileSync(join(split, "slide.json"), JSON.stringify(slide));
  writeFileSync(join(split, "deck.json"), JSON.stringify({ ...project.manifest, slides: ["slide.json"] }));
  await next.json("/projects/open", "POST", { path: "CLI deck" }, 422);
  const imported = await next.json("/projects/import-folder", "POST", { source: "CLI deck", path: "CLI copy" }, 201);
  assert.equal(imported.manifest.slides[0].id, slide.id);
  assert.deepEqual(JSON.parse(readFileSync(join(split, "deck.json"), "utf8")).slides, ["slide.json"]);
  const importedOutside = await next.json("/projects/import-folder", "POST", {
    source: "CLI deck", path: "Imported elsewhere", location: selected.id,
  }, 201);
  assert.equal(importedOutside.folder, join(outside, "Imported elsewhere"));

  await next.stop();
  const outsideDeck = join(outside, "deck.json");
  writeFileSync(outsideDeck, JSON.stringify(project.manifest));
  const launched = await start(t, profile, workspace, outsideDeck);
  assert.ok(launched.launchProjectId);
  assert.equal((await launched.json(`/projects/${launched.launchProjectId}/open`, "POST")).folder, outside);
});

test("legacy chat and independent conversations survive selection, reload, and a server restart", { timeout: 25_000 }, async (t) => {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "carpenter-chats-")));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const profile = join(sandbox, "profile");
  const first = await start(t, profile, sandbox);
  const project = await first.json("/projects", "POST", { title: "Shared deck" }, 201);
  const other = await first.json("/projects", "POST", { title: "Other deck" }, 201);
  const endpoint = `/projects/${project.id}`;
  const entry = join(profile, "projects", project.id);
  const legacyPath = join(entry, "session.json");
  const legacy = {
    messages: [
      { role: "user", content: "Original question\n[context]\nlegacy data" },
      { role: "assistant", content: "Original answer" },
    ],
    codexThread: { id: "old-codex-thread", messageCount: 2 },
  };
  writeFileSync(legacyPath, JSON.stringify(legacy));
  const migrated = await first.json(`${endpoint}/reload`, "POST");
  assert.equal(migrated.chat.id, "default");
  assert.deepEqual(migrated.chat.messages.map((message: { text: string }) => message.text), ["Original question", "Original answer"]);

  const next = await first.json(`${endpoint}/chats`, "POST", {}, 201);
  assert.notEqual(next.id, "default");
  assert.deepEqual(next.messages, []);
  assert.deepEqual(JSON.parse(readFileSync(legacyPath, "utf8")), legacy);
  await first.json(`/projects/${other.id}/chats/${next.id}`, "GET", undefined, 404);
  await first.json(`/projects/${other.id}/chats/${next.id}/messages`, "POST", { message: "Wrong deck" }, 404);
  const turn = await first.request(`${endpoint}/chats/${next.id}/messages`, "POST", { message: "Inspect the presentation." });
  assert.equal(turn.status, 200);
  assert.match(await turn.text(), /event: done/);
  const run = (await first.json(`${endpoint}/runs`))[0];
  assert.equal(run.chatId, next.id);
  assert.equal(run.projectId, project.id);
  assert.deepEqual(JSON.parse(readFileSync(legacyPath, "utf8")), legacy);

  const selected = await first.json(`${endpoint}/chats/default/select`, "POST", {});
  assert.equal(selected.id, "default");
  assert.equal((await first.json(endpoint)).chat.id, "default");
  await first.json(`${endpoint}/chats/${next.id}/select`, "POST", {});
  await first.stop();

  const second = await start(t, profile, sandbox);
  const reopened = await second.json(`${endpoint}/open`, "POST");
  assert.equal(reopened.chat.id, next.id);
  assert.equal(reopened.chat.messages[0].text, "Inspect the presentation.");
  assert.ok(reopened.chat.messages.some((message: { kind: string }) => message.kind === "assistant"));
  assert.match(JSON.stringify(reopened.chat.messages), /Demo provider/);
  const original = await second.json(`${endpoint}/chats/default/select`, "POST", {});
  assert.deepEqual(original.messages.map((message: { text: string }) => message.text), ["Original question", "Original answer"]);
  assert.equal((await second.json(`${endpoint}/reload`, "POST")).chat.id, "default");
  assert.equal((await second.json(`/projects/${other.id}`)).chat.chats.length, 1);
});

test("project deletion removes only the confirmed Carpenter entry", { timeout: 15_000 }, async (t) => {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "carpenter-delete-")));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const profile = join(sandbox, "profile");
  const app = await start(t, profile, sandbox);

  const existing = await app.json("/projects", "POST", { path: "Existing", title: "User files" }, 201);
  const existingPath = join(sandbox, "Existing");
  const existingApi = `/projects/${existing.id}`;
  const deck = readFileSync(join(existingPath, "deck.json"));
  writeFileSync(join(existingPath, "keep.txt"), "owned by user");
  await app.json(`${existingApi}/chats`, "POST", {}, 201);
  await app.json(existingApi, "DELETE", {}, 400);
  await app.json(existingApi, "DELETE", { managed: true }, 409);
  await app.json(existingApi, "DELETE", { managed: false });
  assert.deepEqual(readFileSync(join(existingPath, "deck.json")), deck);
  assert.equal(readFileSync(join(existingPath, "keep.txt"), "utf8"), "owned by user");
  assert.ok(!existsSync(join(profile, "projects", existing.id)));
  await app.json(existingApi, "GET", undefined, 404);
  const reopened = await app.json("/projects/open", "POST", { path: "Existing" });
  assert.notEqual(reopened.id, existing.id);
  assert.equal(reopened.chat.chats.length, 1);

  const managed = await app.json("/projects", "POST", { title: "Managed files" }, 201);
  const managedApi = `/projects/${managed.id}`;
  const managedPath = join(profile, "projects", managed.id);
  const extra = join(managedPath, "unrelated.txt");
  writeFileSync(extra, "unrelated data");
  await app.json(managedApi, "DELETE", { managed: true }, 409);
  assert.equal(readFileSync(extra, "utf8"), "unrelated data");
  rmSync(extra);
  const link = join(managedPath, "assets");
  symlinkSync(existingPath, link, "dir");
  await app.json(managedApi, "DELETE", { managed: true }, 409);
  assert.deepEqual(readFileSync(join(existingPath, "deck.json")), deck);
  unlinkSync(link);
  symlinkSync(existingPath, join(profile, "projects", "linked"), "dir");
  await app.json("/projects/linked", "DELETE", { managed: true }, 409);
  assert.ok(existsSync(join(existingPath, "keep.txt")));

  const entries = join(profile, "projects");
  const movedEntries = join(profile, "other-projects");
  renameSync(entries, movedEntries);
  symlinkSync(movedEntries, entries, "dir");
  await app.json(managedApi, "DELETE", { managed: true }, 409);
  assert.ok(existsSync(join(movedEntries, managed.id, "deck.json")));
  unlinkSync(entries);
  renameSync(movedEntries, entries);

  await app.json(`${managedApi}/chats`, "POST", {}, 201);
  await app.json(managedApi, "DELETE", { managed: true });
  assert.ok(!existsSync(managedPath));
  assert.ok((await app.json("/projects")).every((project: { id: string }) => project.id !== managed.id));
});

test("library previews reuse the disk cache and refresh only when the first slide changes", {
  timeout: 30_000, skip: !findChrome(),
}, async (t) => {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "carpenter-previews-")));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const profile = join(sandbox, "profile");
  const first = await start(t, profile, sandbox);
  const project = await first.json("/projects", "POST", { title: "Preview deck" }, 201);
  const endpoint = `/projects/${project.id}`;
  const entry = join(profile, "projects", project.id);

  async function settled(app: Awaited<ReturnType<typeof start>>) {
    for (let tries = 0; tries < 100; tries++) {
      const summary = (await app.json("/projects")).find((row: { id: string }) => row.id === project.id);
      if (summary && !summary.previewPending) return summary;
      await delay(100);
    }
    assert.fail("thumbnail queue did not settle");
  }

  const original = (await settled(first)).thumbnail as string;
  assert.match(original, /\/thumbnail\/[a-f0-9]{64}$/);
  const response = await first.request(original.replace(/^\/api/, ""));
  const png = Buffer.from(await response.arrayBuffer());
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.equal(png.readUInt32BE(16), 384);
  assert.equal(png.readUInt32BE(20), 216);
  const path = (url: string) => join(entry, `preview-${url.split("/").at(-1)}.png`);
  const version = statSync(path(original)).mtimeMs;
  await first.json(`${endpoint}/slides`, "POST", { title: "Second slide" }, 201);
  assert.equal((await settled(first)).thumbnail, original);
  assert.equal(statSync(path(original)).mtimeMs, version);
  const slide = project.manifest.slides[0];
  const patch = (text: string) => first.json(`${endpoint}/slides/${slide.id}`, "PATCH", {
    ops: [{ op: "replace", path: "/elements/0/paragraphs/0/runs/0/text", value: text }],
  });
  assert.equal((await patch("Intermediate edit")).applied, true);
  assert.equal((await patch("Published edit")).applied, true);
  const updated = (await settled(first)).thumbnail as string;
  assert.notEqual(updated, original);
  assert.ok(!existsSync(path(original)));
  assert.notDeepEqual(readFileSync(path(updated)), png);
  await first.stop();

  const second = await start(t, profile, sandbox);
  const summaries = await second.json("/projects");
  assert.equal(summaries[0].thumbnail, updated);
  assert.equal((await settled(second)).thumbnail, updated);
  const deckPath = join(entry, "deck.json");
  const valid = JSON.parse(readFileSync(deckPath, "utf8"));
  writeFileSync(deckPath, JSON.stringify({ ...valid, slides: ["missing-first-slide.json"] }));
  await second.stop();
  const third = await start(t, profile, sandbox);
  assert.equal((await settled(third)).thumbnail, updated, "unavailable render input keeps the cached thumbnail");
  writeFileSync(deckPath, JSON.stringify({ ...valid, slides: [] }));
  await third.stop();
  const fourth = await start(t, profile, sandbox);
  const summary = await settled(fourth);
  assert.equal(summary.slides, 0);
  assert.equal(summary.thumbnail, undefined);
  assert.ok(!existsSync(path(updated)));
});
