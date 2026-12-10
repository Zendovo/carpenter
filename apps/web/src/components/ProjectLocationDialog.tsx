import { useEffect, useRef, useState } from "react";
import {
  copyProject, importDeckRequest, importPptxRequest, importProjectFolder,
  listWorkspace, newProject, openProjectFolder, selectWorkspaceLocation, type ProjectPayload, type WorkspaceLocation,
} from "../api.js";
import { joinProjectPath, ProjectBrowser, ProjectDialog } from "./ProjectBrowser.js";

export type ProjectLocationMode =
  | { kind: "new" | "open" | "import" }
  | { kind: "copy" | "relink"; id: string; title: string };

const titles = {
  new: "New project",
  open: "Open project",
  import: "Import as a project",
  copy: "Save a copy",
  relink: "Locate project folder",
};

type ImportType = "workspace" | "folder" | "pptx";

export default function ProjectLocationDialog({ mode, onClose, onProject }: {
  mode: ProjectLocationMode;
  onClose: () => void;
  onProject: (project: ProjectPayload & { warnings?: string[] }) => void;
}) {
  const [path, setPath] = useState("");
  const [listing, setListing] = useState<{ root: string; folders: string[] }>();
  const [location, setLocation] = useState<WorkspaceLocation>();
  const [locationOpen, setLocationOpen] = useState(false);
  const [locationInput, setLocationInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [listingError, setListingError] = useState("");
  const [name, setName] = useState(mode.kind === "copy" ? `${mode.title.replace(/[\\/:]/g, "-")} copy` : "");
  const [useExistingFolder, setUseExistingFolder] = useState(false);
  const [importType, setImportType] = useState<ImportType>("workspace");
  const [source, setSource] = useState<{ path: string; root: string; location?: WorkspaceLocation }>();
  const [files, setFiles] = useState<File[]>([]);
  const folderInput = useRef<HTMLInputElement>(null);
  const chooseSource = mode.kind === "import" && importType === "workspace" && source === undefined;
  const needsName = (mode.kind === "new" && !useExistingFolder) || mode.kind === "copy" || (mode.kind === "import" && !chooseSource);
  const readyToImport = importType === "workspace" || files.length > 0;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    setListingError("");
    listWorkspace(path, location?.id).then((result) => {
      if (active) setListing(result);
    }).catch((failure: Error) => {
      if (active) {
        setListingError(failure.message);
      }
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [path, location?.id]);

  useEffect(() => {
    if (importType === "folder") folderInput.current?.setAttribute("webkitdirectory", "");
  }, [importType]);

  function navigate(folder: string) {
    if (folder === path) return;
    setLoading(true);
    setPath(folder);
  }

  async function changeLocation(input: string) {
    setError("");
    setBusy(true);
    try {
      const selected = await selectWorkspaceLocation(input);
      setLoading(true);
      setLocation(selected);
      setPath("");
      setLocationOpen(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (busy || loading || locationOpen || !!listingError || !listing) return;
    setError("");
    if (chooseSource) {
      setSource({ path, root: listing.root, location });
      const sourceName = (path || listing.root).split(/[/\\]/).filter(Boolean).at(-1);
      setName(sourceName ? `${sourceName} copy` : "");
      navigate("");
      return;
    }
    const folderName = name.trim();
    if (needsName && (!folderName || /[\\/:]/.test(folderName) || [".", ".."].includes(folderName))) {
      setError("Enter a name for the new folder.");
      return;
    }
    const destination = joinProjectPath(path, folderName);
    setBusy(true);
    try {
      if (mode.kind === "new") {
        const title = useExistingFolder
          ? (path || listing?.root || "").split(/[/\\]/).at(-1) || "Untitled deck"
          : folderName;
        onProject(await newProject(useExistingFolder ? path : destination, title, useExistingFolder, location?.id));
      }
      if (mode.kind === "open" || mode.kind === "relink") {
        onProject(await openProjectFolder(path, mode.kind === "relink" ? mode.id : undefined, location?.id));
      }
      if (mode.kind === "copy") onProject(await copyProject(mode.id, destination, location?.id));
      if (mode.kind === "import") {
        if (importType === "workspace" && source) {
          onProject(await importProjectFolder(source.path, destination, source.location?.id, location?.id));
        }
        if (importType === "folder") onProject(await importDeckRequest(files, destination, location?.id));
        if (importType === "pptx" && files[0]) onProject(await importPptxRequest(files[0], destination, location?.id));
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  const primary = chooseSource ? "Use this source folder"
    : mode.kind === "open" ? "Open this folder"
    : mode.kind === "relink" ? "Use this folder"
    : mode.kind === "new" ? "Create project"
    : mode.kind === "import" ? "Import a copy" : "Save a copy";

  return (
    <ProjectDialog title={titles[mode.kind]} busy={busy} onClose={onClose}>
      <form className="project-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        {mode.kind === "import" && (
          <label>
            Import from
            <select disabled={busy} value={importType} onChange={(event) => {
              setImportType(event.target.value as ImportType);
              setFiles([]);
              setSource(undefined);
              setPath("");
              setError("");
            }}>
              <option value="workspace">Browse local folders</option>
              <option value="folder">Upload a deck folder</option>
              <option value="pptx">PowerPoint file</option>
            </select>
          </label>
        )}
        {mode.kind === "import" && importType !== "workspace" && (
          <label>
            {importType === "folder" ? "Deck folder" : "PowerPoint file"}
            <input key={importType} ref={folderInput} type="file" disabled={busy}
              accept={importType === "pptx" ? ".pptx" : undefined} onChange={(event) => {
                const selected = Array.from(event.target.files ?? []);
                setFiles(selected);
                if (selected[0]) {
                  const suggested = importType === "folder"
                    ? (selected[0].webkitRelativePath.split("/")[0] || selected[0].name)
                    : selected[0].name.replace(/\.pptx$/i, "");
                  setName(suggested + (importType === "folder" ? " copy" : ""));
                }
              }} />
          </label>
        )}
        {source !== undefined && importType === "workspace" && (
          <div className="project-source">
            <span>From {source.path ? joinProjectPath(source.root, source.path) : source.root}</span>
            <button type="button" className="btn ghost sm" disabled={busy} onClick={() => {
              setLocation(source.location);
              navigate(source.path);
              setSource(undefined);
            }}>Change</button>
          </div>
        )}
        {mode.kind === "new" && (
          <label className="project-option">
            <input type="checkbox" disabled={busy} checked={useExistingFolder}
              onChange={(event) => setUseExistingFolder(event.target.checked)} />
            Create in an existing folder
          </label>
        )}
        <div className="project-picker-heading">
          <p className="project-field-label">
            {chooseSource ? "Source folder" : needsName ? "Save in" :
              useExistingFolder ? "Project folder" : "Folder containing deck.json"}
          </p>
          <button className="btn ghost sm" type="button" aria-expanded={locationOpen} disabled={busy}
            onClick={() => { setLocationOpen((open) => !open); setError(""); }}>
            {locationOpen ? "Back to folders" : "Change location"}
          </button>
        </div>
        {locationOpen ? (
          <div className="project-form">
            <label>
              Folder path
              <input type="text" value={locationInput} placeholder="~/Documents"
                onChange={(event) => setLocationInput(event.target.value)} disabled={busy}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  if (locationInput.trim() && !busy) void changeLocation(locationInput);
                }} />
            </label>
            <div className="project-dialog-actions">
              <button className="btn ghost sm" type="button" disabled={busy}
                onClick={() => void changeLocation("~")}>Home folder</button>
              {location && (
                <button className="btn ghost sm" type="button" disabled={busy}
                  onClick={() => {
                    setLoading(true);
                    setPath("");
                    setLocation(undefined);
                    setLocationOpen(false);
                  }}>Default workspace</button>
              )}
              <button className="btn sm" type="button" disabled={busy || !locationInput.trim()}
                onClick={() => void changeLocation(locationInput)}>Go to folder</button>
            </div>
          </div>
        ) : (
          <ProjectBrowser root={location?.root ?? listing?.root ?? "Workspace"} path={path}
            folders={loading || listingError ? [] : listing?.folders ?? []} busy={busy || loading} onNavigate={navigate}>
            {loading ? <p className="project-muted" role="status">Reading folders…</p>
              : listingError ? <p className="project-muted">Go back to a parent folder or change location.</p>
              : undefined}
          </ProjectBrowser>
        )}
        {needsName && (
          <label>
            New folder name
            <input type="text" disabled={busy || locationOpen} value={name} onChange={(event) => setName(event.target.value)} required />
          </label>
        )}
        {(error || (!locationOpen && listingError)) && <p className="project-error" role="alert">{error || listingError}</p>}
        <div className="project-dialog-actions">
          <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy || loading || locationOpen || !!listingError || !listing || !readyToImport}>
            {busy ? "Working…" : primary}
          </button>
        </div>
      </form>
    </ProjectDialog>
  );
}
