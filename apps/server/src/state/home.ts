import { existsSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * User data root. `CARPENTER_HOME` wins; the old `PPTTHING_HOME` name is kept
 * as a fallback for existing profiles and tests. On first run after the rename,
 * a legacy `~/.pptthing` directory is moved to `~/.carpenter` when possible.
 */
export function carpenterHome(): string {
  const explicit = process.env.CARPENTER_HOME ?? process.env.PPTTHING_HOME;
  if (explicit) return explicit;

  const next = join(homedir(), ".carpenter");
  const previous = join(homedir(), ".pptthing");
  if (!existsSync(next) && existsSync(previous)) {
    try {
      renameSync(previous, next);
    } catch {
      return previous;
    }
  }
  return next;
}
