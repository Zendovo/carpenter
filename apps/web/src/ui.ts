/** Cross-pane UI intents. Components stay decoupled; App wires the panes. */

export const FOCUS_AGENT = "carpenter:focus-agent";
export const FOCUS_CHECKS = "carpenter:focus-checks";

/** Focus the copilot composer, optionally prefilling a prompt. */
export function focusAgent(text?: string): void {
  window.dispatchEvent(new CustomEvent(FOCUS_AGENT, { detail: text }));
}

/** Open the checks panel. */
export function focusChecks(): void {
  window.dispatchEvent(new Event(FOCUS_CHECKS));
}
