import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { carpenterHome } from "./home.js";

export type ModelProviderKind = "opencode" | "openai" | "custom" | "demo";
export type KeySource = "settings" | "opencode-auth" | "env" | "none";

export interface ModelSettings {
  baseUrl?: string;
  apiKey?: string;
  updatedAt?: string;
}

export interface PublicModelSettings {
  provider: ModelProviderKind;
  /** Effective URL used by the server (may come from env/defaults). */
  baseUrl: string;
  /** URL explicitly saved from the settings modal, if any. */
  configuredBaseUrl?: string;
  defaultBaseUrl: string;
  hasApiKey: boolean;
  /** Where the effective key came from, never the key itself. */
  keySource: KeySource;
  updatedAt?: string;
}

const DEFAULT_OPENCODE_URL = "https://opencode.ai/zen/go/v1";
const DEFAULT_OPENAI_URL = "https://api.openai.com/v1";

function rootDir(): string {
  return carpenterHome();
}

export function modelSettingsPath(): string {
  return join(rootDir(), "model-settings.json");
}

export function readModelSettings(): ModelSettings {
  try {
    const raw = JSON.parse(readFileSync(modelSettingsPath(), "utf8")) as ModelSettings;
    return {
      ...(typeof raw.baseUrl === "string" && raw.baseUrl.trim() ? { baseUrl: raw.baseUrl.trim() } : {}),
      ...(typeof raw.apiKey === "string" && raw.apiKey ? { apiKey: raw.apiKey } : {}),
      ...(typeof raw.updatedAt === "string" ? { updatedAt: raw.updatedAt } : {}),
    };
  } catch {
    return {};
  }
}

function writeModelSettings(settings: ModelSettings): void {
  const path = modelSettingsPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(settings, null, 2) + "\n", { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    /* chmod may fail on some filesystems; the file is still local */
  }
}

export function saveModelSettings(input: {
  baseUrl?: string | null;
  apiKey?: string | null;
  clearApiKey?: boolean;
}): ModelSettings {
  const current = readModelSettings();
  const next: ModelSettings = { ...current };
  if (input.baseUrl !== undefined) {
    const url = typeof input.baseUrl === "string" ? input.baseUrl.trim().replace(/\/+$/, "") : "";
    if (url) next.baseUrl = url;
    else delete next.baseUrl;
  }
  if (input.clearApiKey || input.apiKey === null) delete next.apiKey;
  else if (typeof input.apiKey === "string" && input.apiKey.trim()) next.apiKey = input.apiKey.trim();
  next.updatedAt = new Date().toISOString();
  writeModelSettings(next);
  return next;
}

function authFileKey(): string | undefined {
  const path = process.env.OPENCODE_KEY_PATH ?? join(homedir(), ".local/share/opencode/auth.json");
  try {
    if (!existsSync(path)) return undefined;
    const auth = JSON.parse(readFileSync(path, "utf8")) as Record<string, { key?: unknown }>;
    const key = auth["opencode-go"]?.key;
    return typeof key === "string" && key.length > 0 ? key : undefined;
  } catch {
    return undefined;
  }
}

export interface ResolvedConnection {
  provider: ModelProviderKind;
  baseUrl: string;
  defaultBaseUrl: string;
  apiKey?: string;
  keySource: KeySource;
}

/**
 * Resolve the effective provider connection. Precedence:
 *   saved settings → opencode auth.json (for the Go gateway) → environment.
 */
export function resolveConnection(): ResolvedConnection {
  const settings = readModelSettings();
  const mode = process.env.AGENT_PROVIDER;
  const explicitDemo = mode === "demo";
  const allowEnvAuth = mode === "opencode" || mode === "openai" || Boolean(settings.baseUrl) || Boolean(settings.apiKey);
  const openaiDefault = mode === "openai";
  const defaultBaseUrl = openaiDefault
    ? process.env.AGENT_BASE_URL?.replace(/\/+$/, "") || DEFAULT_OPENAI_URL
    : DEFAULT_OPENCODE_URL;
  const baseUrl = settings.baseUrl ?? defaultBaseUrl;
  let isOpencode = false;
  let isOfficialOpenAI = false;
  try {
    const host = new URL(baseUrl).hostname;
    isOpencode = /(^|\.)opencode\.ai$/i.test(host);
    isOfficialOpenAI = /(^|\.)openai\.com$/i.test(host);
  } catch {
    /* invalid URL falls through to a custom provider; the settings route validates writes */
  }

  let apiKey = settings.apiKey;
  let keySource: KeySource = apiKey ? "settings" : "none";
  if (!apiKey && !explicitDemo && allowEnvAuth && isOpencode) {
    const auth = authFileKey();
    if (auth) {
      apiKey = auth;
      keySource = "opencode-auth";
    }
  }
  if (!apiKey && !explicitDemo && allowEnvAuth) {
    const envKey = process.env.OPENCODE_API_KEY || process.env.AGENT_API_KEY;
    if (envKey) {
      apiKey = envKey;
      keySource = "env";
    }
  }

  const provider: ModelProviderKind = !apiKey
    ? "demo"
    : isOpencode
      ? "opencode"
      : isOfficialOpenAI
        ? "openai"
        : "custom";

  return {
    provider,
    baseUrl,
    defaultBaseUrl,
    ...(apiKey ? { apiKey } : {}),
    keySource,
  };
}

export function publicModelSettings(): PublicModelSettings {
  const settings = readModelSettings();
  const conn = resolveConnection();
  return {
    provider: conn.provider,
    baseUrl: conn.baseUrl,
    ...(settings.baseUrl ? { configuredBaseUrl: settings.baseUrl } : {}),
    defaultBaseUrl: conn.defaultBaseUrl,
    hasApiKey: Boolean(conn.apiKey),
    keySource: conn.keySource,
    ...(settings.updatedAt ? { updatedAt: settings.updatedAt } : {}),
  };
}
