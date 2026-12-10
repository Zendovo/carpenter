import { useEffect, useRef, useState } from "react";
import { deleteProject, listProjects, openRecentProject, type ProjectPayload, type ProjectSummary } from "../api.js";
import { ProjectDialog } from "./ProjectBrowser.js";
import type { ProjectLocationMode } from "./ProjectLocationDialog.js";

export default function ProjectHome({ onProject, onLocation, launchError }: {
  onProject: (project: ProjectPayload) => void;
  launchError: string;
  onLocation: (mode: ProjectLocationMode) => void;
}) {
  const [projects, setProjects] = useState<ProjectSummary[]>();
  const [opening, setOpening] = useState<string>();
  const [target, setTarget] = useState<ProjectSummary>();
  const [deleting, setDeleting] = useState(false);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const deleted = useRef(new Set<string>());

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      let delay = 15_000;
      try {
        const result = await listProjects();
        if (active) {
          setProjects(result.filter((project) => !deleted.current.has(project.id)));
          if (result.some((project) => project.previewPending)) delay = 1500;
        }
      } catch (failure) {
        if (active) setError(failure instanceof Error ? failure.message : String(failure));
      }
      if (active) timer = setTimeout(() => void refresh(), delay);
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, []);

  async function open(id: string) {
    setOpening(id);
    setError("");
    try {
      onProject(await openRecentProject(id));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      await listProjects().then(setProjects).catch(() => {});
    } finally {
      setOpening(undefined);
    }
  }

  async function remove() {
    if (!target || deleting) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await deleteProject(target.id, target.managed);
      deleted.current.add(target.id);
      setProjects((current) => current?.filter((project) => project.id !== target.id));
      setTarget(undefined);
    } catch (failure) {
      setDeleteError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setDeleting(false);
    }
  }

  function projectGroup(title: string, items: ProjectSummary[]) {
    if (!items.length) return null;
    return (
      <section className="project-library-group" aria-label={title}>
        <h2>{title}</h2>
        <ul className="project-library-grid">
          {items.map((project) => (
            <li className="project-card" key={project.id}>
              <button className="project-card-open" disabled={!!opening}
                onClick={() => project.missing
                  ? onLocation({ kind: "relink", id: project.id, title: project.title })
                  : void open(project.id)}>
                <span className="project-card-preview">
                  {project.thumbnail && !project.missing
                    ? <img src={project.thumbnail} alt="" loading="lazy" />
                    : <span className="material-symbols-outlined" aria-hidden="true">
                        {project.missing ? "folder_off" : "slideshow"}
                      </span>}
                </span>
                <span className="project-card-title">{project.title}</span>
                <span className="project-card-path" title={project.folder}>{project.folder}</span>
                <span className="project-card-meta">
                  {opening === project.id ? "Opening…" : project.missing ? "Locate folder" :
                    `${project.slides} ${project.slides === 1 ? "slide" : "slides"}`}
                </span>
              </button>
              <div className="project-card-actions">
                {project.managed && (
                  <button className="btn ghost sm" disabled={!!opening}
                    onClick={() => onLocation({ kind: "copy", id: project.id, title: project.title })}>
                    Save a copy
                  </button>
                )}
                <button className="iconbtn project-delete" disabled={!!opening}
                  aria-label={`Delete project ${project.title}`} title="Delete project"
                  onClick={() => { setDeleteError(""); setTarget(project); }}>
                  <span className="material-symbols-outlined" aria-hidden="true">delete</span>
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  const search = query.trim().toLocaleLowerCase();
  const matching = projects?.filter((project) => !search ||
    [project.title, project.folder].some((value) => value.toLocaleLowerCase().includes(search)));

  return (
    <div className="project-home">
      <header className="project-home-brand">
        <img src="/carpenter-mark.png" alt="" />
        <span>Carpenter</span>
      </header>
      <main>
        <div className="project-home-heading">
          <h1>Project library</h1>
          <div className="project-home-actions">
            <button className="btn ghost" disabled={!!opening} onClick={() => onLocation({ kind: "import" })}>Import</button>
            <button className="btn ghost" disabled={!!opening} onClick={() => onLocation({ kind: "open" })}>
              <span className="material-symbols-outlined" aria-hidden="true">folder_open</span>
              Open folder
            </button>
            <button className="btn primary" disabled={!!opening} onClick={() => onLocation({ kind: "new" })}>
              <span className="material-symbols-outlined" aria-hidden="true">add</span>
              New project
            </button>
          </div>
        </div>
        <p className="project-muted">This library shows folders registered with Carpenter and presentations stored in Carpenter’s local profile.</p>
        {(error || launchError) && <p className="project-error" role="alert">{error || launchError}</p>}
        {projects?.length ? (
          <>
            <input className="project-library-search" type="search" aria-label="Search projects" placeholder="Search projects"
              value={query} onChange={(event) => setQuery(event.target.value)} />
            {matching?.length ? (
              <>
                {projectGroup("Project folders", matching.filter((project) => !project.managed))}
                {projectGroup("Stored by Carpenter", matching.filter((project) => project.managed))}
              </>
            ) : <p className="project-muted">No projects match your search.</p>}
          </>
        ) : projects ? (
          <div className="project-empty">
            <span className="material-symbols-outlined" aria-hidden="true">folder_open</span>
            <p>Create a project or open a folder that contains <code>deck.json</code>.</p>
          </div>
        ) : !error ? (
          <p className="project-muted" role="status">Reading projects…</p>
        ) : null}
      </main>
      {target && (
        <ProjectDialog title="Delete project" busy={deleting} onClose={() => setTarget(undefined)}>
          <p>{target.managed
            ? <>Permanently delete <strong>{target.title}</strong>, including its deck files, chats and agent runs?</>
            : <>Remove <strong>{target.title}</strong> from the library and permanently delete its chats and agent runs? The deck and files in the project folder will stay on disk.</>}</p>
          <p className="project-confirm-path">{target.folder}</p>
          {deleteError && <p className="project-error" role="alert">{deleteError}</p>}
          <div className="project-confirm-actions">
            <button className="btn ghost" autoFocus disabled={deleting} onClick={() => setTarget(undefined)}>Cancel</button>
            <button className="btn danger" disabled={deleting} onClick={() => void remove()}>
              {deleting ? "Deleting…" : target.managed ? "Delete project" : "Remove from library"}
            </button>
          </div>
        </ProjectDialog>
      )}
    </div>
  );
}
