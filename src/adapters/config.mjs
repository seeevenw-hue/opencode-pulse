import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const CONFIG_DIR = process.env.OPENCODE_CONFIG_DIR || path.join(os.homedir(), ".config/opencode");

function stripJsonc(text) {
  let out = "";
  let inString = false;
  let line = false;
  let block = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], n = text[i + 1];
    if (line) { if (c === "\n") { line = false; out += c; } continue; }
    if (block) { if (c === "*" && n === "/") { block = false; i++; } continue; }
    if (inString) {
      out += c;
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') { inString = true; out += c; continue; }
    if (c === "/" && n === "/") { line = true; i++; continue; }
    if (c === "/" && n === "*") { block = true; i++; continue; }
    out += c;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function existingConfigFile(dir) {
  if (!dir) return null;
  for (const name of ["opencode.jsonc", "opencode.json"]) {
    const file = path.join(dir, name);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

function readLayer(file, scope) {
  if (!file) return { scope, state: "missing", path: null, value: {}, error: null };
  try {
    return { scope, state: "ready", path: file, value: JSON.parse(stripJsonc(fs.readFileSync(file, "utf8"))), error: null };
  } catch (error) {
    return { scope, state: "invalid", path: file, value: {}, error: String(error?.message || error) };
  }
}

function merge(base, override) {
  if (!override || typeof override !== "object" || Array.isArray(override)) return override;
  const result = { ...(base && typeof base === "object" && !Array.isArray(base) ? base : {}) };
  for (const [key, value] of Object.entries(override)) {
    result[key] = value && typeof value === "object" && !Array.isArray(value)
      ? merge(result[key], value)
      : value;
  }
  return result;
}

export function readConfigDetailed({ configDir = CONFIG_DIR, projectDir = null } = {}) {
  const layers = [readLayer(existingConfigFile(configDir), "global")];
  if (projectDir) layers.push(readLayer(existingConfigFile(projectDir), "project"));
  const valid = layers.filter((layer) => layer.state === "ready");
  return {
    config: valid.reduce((result, layer) => merge(result, layer.value), {}),
    layers,
    errors: layers.filter((layer) => layer.state === "invalid").map(({ scope, path: file, error }) => ({ scope, path: file, error })),
    configDir,
    projectDir,
  };
}

export function readConfig(configDir = CONFIG_DIR, projectDir = null) {
  return readConfigDetailed({ configDir, projectDir }).config;
}

export function providerBaseUrls(configDir = CONFIG_DIR, projectDir = null) {
  const cfg = readConfig(configDir, projectDir);
  return Object.fromEntries(Object.entries(cfg.providers || {}).map(([id, provider]) => [id, provider?.settings?.baseURL || null]));
}

export function installedAgents(configDir = CONFIG_DIR) {
  const names = new Set();
  const dir = path.join(configDir, "agents");
  if (fs.existsSync(dir)) for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".md")) names.add(entry.name.replace(/\.md$/, ""));
  }
  for (const name of Object.keys(readConfig(configDir).agents || {})) names.add(name);
  return [...names].sort();
}

export function mcpServers(configDir = CONFIG_DIR) {
  return Object.keys(readConfig(configDir).mcp?.servers || {}).sort();
}

export function installedSkills(configDir = CONFIG_DIR) {
  const dir = path.join(configDir, "skills");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => entry.name).sort();
}
