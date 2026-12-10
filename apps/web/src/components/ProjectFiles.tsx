import { useEffect, useState } from "react";
import { addImage, attachDocument } from "../actions.js";
import { listProjectFiles, type ProjectFileListing } from "../api.js";
import { joinProjectPath, ProjectBrowser } from "./ProjectBrowser.js";

export default function ProjectFiles({ id, folder, disabled, onClose }: {
  id: string;
  folder: string;
  disabled: boolean;
  onClose: () => void;
}) {
  const [path, setPath] = useState("");
  const [listing, setListing] = useState<ProjectFileListing>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setListing(undefined);
    setError("");
    listProjectFiles(id, path).then((result) => {
      if (active) setListing(result);
    }).catch((failure: Error) => {
      if (active) setError(failure.message);
    });
    return () => { active = false; };
  }, [id, path]);

  async function choose(file: ProjectFileListing["files"][number]) {
    setBusy(true);
    setError("");
    try {
      const source = joinProjectPath(path, file.name);
      if (file.kind === "image") await addImage(source);
      else await attachDocument(source);

    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="project-files-pane" aria-label="Project files">
      <header>
        <strong>Project files</strong>
        <button type="button" className="iconbtn" aria-label="Close project files" onClick={onClose}>
          <span className="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <ProjectBrowser root={folder} path={path} folders={listing?.folders ?? []} busy={busy} onNavigate={(next) => {
        setListing(undefined);
        setPath(next);
      }}>
        {listing?.files.map((file) => (
          <button type="button" key={file.name} className="project-file-row" disabled={busy || disabled}
            onClick={() => void choose(file)}>
            <span className="material-symbols-outlined" aria-hidden="true">{file.kind === "pdf" ? "picture_as_pdf" : "image"}</span>
            {file.name}
            <span className="project-file-tail">{file.kind === "pdf" ? "Attach PDF" : "Insert image"}</span>
          </button>
        ))}
        {listing && listing.files.length === 0 && listing.folders.length === 0 && (
          <p className="project-muted">No images, PDFs, or subfolders here.</p>
        )}
      </ProjectBrowser>
      {busy && <p className="project-muted" role="status">Adding file…</p>}
      {!listing && !error && <p className="project-muted" role="status">Reading project files…</p>}
      {error && <p className="project-error" role="alert">{error}</p>}
    </section>
  );
}
