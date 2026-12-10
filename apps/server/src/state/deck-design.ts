import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { carpenterHome } from "./home.js";
import { deckFolder, readProjectFile } from "./persist.js";
import { missingFile, projectPath, ProjectFileError, writeAtomic } from "./project-files.js";
import type { ProjectState } from "./store.js";

export const PROJECT_DESIGN_FILE = "carpenter.design.md";
const GUIDELINES_FILE = "design-guidelines.md";
export const MAX_DESIGN_BYTES = 8 * 1024;

// Render and revise, concentrate detail in the content, and study reference intent.
// Adapted for slides from Damir Sokolovsky's Unslop (CC BY 4.0).
// See docs/internal/presentation-design-follow-up.md for source and changes.
const DEFAULT_GUIDELINES = `# Presentation design guidelines

- Give each slide one job and one clear focal point. Put supporting detail in speaker notes or a later slide. Organize related parts with shared alignment, spacing and type hierarchy.
- Use a repeatable type scale with strong title/body distinction and generous text boxes. Prefer deck fonts and check their readability at presentation size. Shorten copy before shrinking it.
- Set one primary accent against a coherent foreground and background. Assign secondary colors to recurring actors or states only when they help readers follow the story. Pair those colors with labels or other cues.
- Choose the composition for the content. Use a diagram when it explains a relationship, sequence or decision. Use native tables for precise comparisons, with short cells, clear alignment, quiet rules and readable headers.
- Use cards, borders and fills only where they clarify a real boundary. Choose one restrained node treatment and consistent corners. Omit decorative eyebrows, recurring footer copy, arbitrary transparency and forced groups of three.
- Review the deck contact sheet for pacing and repetition. Open full-size renders for every new or visually changed slide. Check text fit, contrast and spacing between labels, participant boxes, arrows and lifelines. Fix issues and re-render the affected slides.

## Reference patterns

- A cover can pair a short left-aligned title and promise with a simple relationship diagram on the right. Three equal cards with ornamental borders would distract from that relationship.
- A roles slide can place the actors in one labeled composition, with technical endpoint details in the notes. Repeating the same card grid on the next sequence slide would obscure the reading order.
`;

type DesignProject = Pick<ProjectState, "id" | "folder" | "deleted">;
export interface DesignDocument {
  markdown: string;
  revision: string | null;
}

function readMarkdown(root: string, file: string, fallback = ""): DesignDocument {
  try {
    const bytes = readProjectFile(root, file, MAX_DESIGN_BYTES);
    return { markdown: bytes.toString("utf8"), revision: createHash("sha256").update(bytes).digest("hex") };
  } catch (error) {
    if (missingFile(error)) return { markdown: fallback, revision: null };
    throw error;
  }
}

function saveMarkdown(root: string, file: string, markdown: unknown, expected: unknown): DesignDocument {
  if (typeof markdown !== "string" || Buffer.byteLength(markdown) > MAX_DESIGN_BYTES) {
    throw new ProjectFileError("Design text must be UTF-8 Markdown up to 8 KiB.", 422);
  }
  if (expected !== null && (typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected))) {
    throw new ProjectFileError("Read the current design text before saving.");
  }
  const checkRevision = () => {
    if (readMarkdown(root, file).revision !== expected) {
      throw new ProjectFileError("Design text changed on disk. Reload it before saving.", 409);
    }
  };
  checkRevision();
  writeAtomic(projectPath(root, file, true), markdown, checkRevision);
  return readMarkdown(root, file);
}

export function readDesignGuidelines(): DesignDocument {
  const home = carpenterHome();
  try {
    return readMarkdown(realpathSync(home), GUIDELINES_FILE, DEFAULT_GUIDELINES);
  } catch (error) {
    if (missingFile(error)) return { markdown: DEFAULT_GUIDELINES, revision: null };
    throw error;
  }
}

export function saveDesignGuidelines(markdown: unknown, revision: unknown): DesignDocument {
  const home = carpenterHome();
  mkdirSync(home, { recursive: true });
  return saveMarkdown(realpathSync(home), GUIDELINES_FILE, markdown, revision);
}

export function readProjectDesign(p: DesignProject): DesignDocument {
  return readMarkdown(deckFolder(p), PROJECT_DESIGN_FILE);
}

export function saveProjectDesign(p: DesignProject, markdown: unknown, revision: unknown): DesignDocument {
  return saveMarkdown(deckFolder(p), PROJECT_DESIGN_FILE, markdown, revision);
}
