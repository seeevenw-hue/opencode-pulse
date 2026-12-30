import os from "node:os";
import path from "node:path";
import fs from "node:fs";

function firstExisting(candidates) {
  return candidates.find((candidate) => {
    try { return fs.existsSync(candidate); } catch { return false; }
  }) || null;
}

export function resolveDataPaths(options = {}, env = process.env, platform = process.platform, home = os.homedir()) {
  const dataHome = env.XDG_DATA_HOME || (platform === "win32" ? env.LOCALAPPDATA || path.join(home, "AppData", "Local") : path.join(home, ".local", "share"));
  const dataRoot = options.dataDir || env.PULSE_DATA_DIR || path.join(dataHome, "opencode", "pulse");
  const dbFile = options.dbFile || path.join(dataRoot, "usage.db");
  const sourceDb = options.sourceDb || env.OPENCODE_DB || path.join(dataHome, "opencode", "opencode.db");
  return { dataRoot, dbFile, sourceDb };
}

export function discoverPaths(options = {}, env = process.env, platform = process.platform, home = os.homedir()) {
  const configHome = env.XDG_CONFIG_HOME || (platform === "win32" ? env.APPDATA || path.join(home, "AppData", "Roaming") : path.join(home, ".config"));
  const dataHome = env.XDG_DATA_HOME || (platform === "win32" ? env.LOCALAPPDATA || path.join(home, "AppData", "Local") : path.join(home, ".local", "share"));
  const dbCandidates = [options.sourceDb || env.OPENCODE_DB || path.join(dataHome, "opencode", "opencode.db")];
  const configCandidates = [options.configDir || env.OPENCODE_CONFIG_DIR || path.join(configHome, "opencode")];
  const sourceDb = firstExisting(dbCandidates);
  const configDir = firstExisting(configCandidates);
  return {
    sourceDb,
    configDir,
    candidates: { sourceDb: dbCandidates, configDir: configCandidates },
    capabilities: [
      sourceDb
        ? { id: "history.sqlite", state: "ready", source: sourceDb, message: "OpenCode history database discovered" }
        : { id: "history.sqlite", state: "missing", message: "OpenCode history database was not discovered" },
      configDir
        ? { id: "config.providers", state: "ready", source: configDir, message: "OpenCode config directory discovered" }
        : { id: "config.providers", state: "missing", message: "OpenCode config directory was not discovered" },
    ],
  };
}
