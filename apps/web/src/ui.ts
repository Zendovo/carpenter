/** Cross-pane UI intents. Components stay decoupled; App wires the panes. */

export const FOCUS_AGENT = "carpenter:focus-agent";
export const FOCUS_CHECKS = "carpenter:focus-checks";
export const ADD_TO_CHAT = "carpenter:add-to-chat";

/** Focus the copilot composer, optionally prefilling a prompt. */
export function focusAgent(text?: string): void {
  window.dispatchEvent(new CustomEvent(FOCUS_AGENT, { detail: text }));
}

/** Append an @element reference to the copilot composer without replacing its draft. */
export function addToChat(elementId: string): void {
  window.dispatchEvent(new CustomEvent(ADD_TO_CHAT, { detail: elementId }));
}

/** Open the checks panel. */
export function focusChecks(): void {
  window.dispatchEvent(new Event(FOCUS_CHECKS));
}
