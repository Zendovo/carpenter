import { useEffect, useRef, type ReactNode } from "react";

export const joinProjectPath = (folder: string, name: string) => folder ? `${folder}/${name}` : name;

export function ProjectDialog({ title, busy, onClose, children }: {
  title: string;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog ref={ref} className="project-dialog" aria-label={title} onCancel={(event) => {
      event.preventDefault();
      if (!busy) onClose();
    }}>
      <div className="project-dialog-heading">
        <h2>{title}</h2>
        <button type="button" className="iconbtn" aria-label="Close" onClick={onClose} disabled={busy}>
          <span className="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function ProjectBrowser({ root, path, folders, busy, onNavigate, children }: {
  root: string;
  path: string;
  folders: string[];
  busy: boolean;
  onNavigate: (path: string) => void;
  children?: ReactNode;
}) {
  const parts = path ? path.split("/") : [];
  return (
    <div className="project-browser">
      <nav className="project-breadcrumb" aria-label="Folder path" title={joinProjectPath(root, path)}>
        <button type="button" disabled={busy || !path} onClick={() => onNavigate("")}>{root}</button>
        {parts.map((part, index) => (
          <span key={index}>
            <span aria-hidden="true">/</span>
            <button type="button" disabled={busy || index === parts.length - 1}
              onClick={() => onNavigate(parts.slice(0, index + 1).join("/"))}>{part}</button>
          </span>
        ))}
      </nav>
      <div className="project-browser-list">
        {folders.map((folder) => (
          <button type="button" className="project-file-row" key={folder} disabled={busy}
            onClick={() => onNavigate(joinProjectPath(path, folder))}>
            <span className="material-symbols-outlined" aria-hidden="true">folder</span>
            {folder}
            <span className="material-symbols-outlined project-file-tail" aria-hidden="true">chevron_right</span>
          </button>
        ))}
        {children}
        {folders.length === 0 && !children && <p className="project-muted">No subfolders.</p>}
      </div>
    </div>
  );
}
