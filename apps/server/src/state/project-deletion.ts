import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { slideImageSources, type Deck, type Slide } from "@carpenter/dialect";
import { carpenterHome } from "./home.js";
import { loadProjectLocation, projectDir, projectIds, projectsRoot, readProjectFile } from "./persist.js";
import { missingFile, projectPath, ProjectFileError } from "./project-files.js";

export function containsFolder(parent: string, folder: string): boolean {
  const child = relative(parent, folder);
  return child === "" || (!child.startsWith(`..${sep}`) && child !== ".." && !isAbsolute(child));
}

const appFile = /^(?:settings\.json|location\.json|session\.json|chats\.json|chats\/[\w-]+\.json|visuals\/\d+-[a-f0-9]{8}\.png|preview-[a-f0-9]{64}\.png|\.carpenter-[a-f0-9-]+\.tmp)$/;
const runFile = /^runs\/[\w-]+\/(?:run\.json|checkpoints\.sqlite(?:-wal|-shm|-journal)?|events(?:-damaged-[\w-]+)?\.jsonl|conversation\.json|deck-(?:before|after(?:-tool-\d+)?)\.json|review\.json|tool-\d+(?:-[a-f0-9]+\.png|\.json)|model-\d+-input-\d+-\d+\.(?:png|jpg|gif))$/;

function verifyContents(entry: string, owned: Set<string>, directory = ""): void {
  for (const item of readdirSync(join(entry, directory), { withFileTypes: true })) {
    const path = directory ? `${directory}/${item.name}` : item.name;
    if (item.isDirectory()) {
      const known = [...owned].some((file) => file.startsWith(path + "/")) ||
        /^(?:assets|documents|slides|chats|visuals|runs(?:\/[\w-]+)?)$/.test(path);
      if (known) {
        verifyContents(entry, owned, path);
        continue;
      }
    }
    if (item.isFile() && (owned.has(path) || appFile.test(path) || runFile.test(path))) continue;
    throw new ProjectFileError(`The project contains an unrecognized file or link (${path}). Move it out before deleting the project.`, 409);
  }
}

function ownedDeckFiles(entry: string): Set<string> {
  const manifest = JSON.parse(readProjectFile(entry, "deck.json").toString("utf8")) as Deck;
  const files = new Set(["deck.json"]);
  if (manifest.defaultBackground?.image) files.add(manifest.defaultBackground.image);
  const addImages = (slide: Slide) => {
    for (const src of slideImageSources(slide)) files.add(src);
  };
  for (const slide of manifest.slides) {
    if (typeof slide === "string") {
      files.add(slide);
      try { addImages(JSON.parse(readProjectFile(entry, slide).toString("utf8"))); }
      catch (error) { if (!missingFile(error)) throw error; }
    } else {
      addImages(slide);
    }
  }
  const index = "documents/index.json";
  try {
    const { documents } = JSON.parse(readProjectFile(entry, index).toString("utf8"));
    files.add(index);
    for (const doc of documents) files.add(`documents/${doc.id}.pdf`);
  } catch (error) {
    if (!missingFile(error)) throw error;
  }
  return files;
}

/** Remove only a verified profile entry. A registered deck folder is never a deletion target. */
export function removeProjectEntry(id: string, expectedManaged: boolean): void {
  const dir = projectDir(id);
  try {
    if (!lstatSync(carpenterHome()).isDirectory() || !lstatSync(projectsRoot()).isDirectory() || !lstatSync(dir).isDirectory()) {
      throw new ProjectFileError("The project entry is not a regular folder.", 409);
    }
  } catch (error) {
    if (missingFile(error)) throw new ProjectFileError("Project not found.", 404);
    throw error;
  }
  const entry = projectPath(realpathSync(projectsRoot()), id);
  const location = loadProjectLocation(id);
  const locationFile = join(entry, "location.json");
  try {
    lstatSync(locationFile);
    if (!location) throw new ProjectFileError("Carpenter could not verify where this project is stored.", 409);
  } catch (error) {
    if (!missingFile(error)) throw error;
  }
  if (expectedManaged !== !location) {
    throw new ProjectFileError("The project storage changed. Refresh the library and confirm again.", 409);
  }
  const folders = [location?.folder, ...projectIds().filter((other) => other !== id)
    .map((other) => loadProjectLocation(other)?.folder)];
  for (const folder of folders) {
    if (!folder) continue;
    const canonical = (() => { try { return realpathSync(folder); } catch { return folder; } })();
    if (containsFolder(entry, folder) || containsFolder(entry, canonical)) {
      throw new ProjectFileError("A registered project folder is inside this entry. Move it before deleting.", 409);
    }
  }
  let files = new Set<string>();
  if (!location) {
    try { files = ownedDeckFiles(entry); }
    catch {
      throw new ProjectFileError("Carpenter could not verify the files in this managed presentation.", 409);
    }
  }
  verifyContents(entry, files);
  // The rename removes the entry from the library atomically before cleanup.
  if (realpathSync(entry) !== entry || !lstatSync(entry).isDirectory()) {
    throw new ProjectFileError("The project folder changed. Refresh the library and try again.", 409);
  }
  const removed = join(dirname(entry), `.deleted-${randomUUID()}`);
  renameSync(entry, removed);
  try { rmSync(removed, { recursive: true }); }
  catch (error) { console.error("[projects] could not clean up removed profile entry:", error); }
}
