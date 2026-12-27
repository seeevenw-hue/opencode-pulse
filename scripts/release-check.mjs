import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf8"));

function fail(message) {
  console.error(`✖ ${message}`);
  process.exit(1);
}

function runNode(args, label) {
  console.log(`> ${label}`);
  const result = spawnSync(process.execPath, args, { cwd: packageDir, stdio: "inherit" });
  if (result.status !== 0) fail(`${label} failed with exit code ${result.status ?? "unknown"}`);
}

const guiManifest = fs.readFileSync(path.join(packageDir, "gui/plugin.toml"), "utf8");
const guiVersion = guiManifest.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
if (guiVersion !== packageJson.version) {
  fail(`gui/plugin.toml version (${guiVersion ?? "missing"}) must match package.json (${packageJson.version})`);
}

runNode([
  "--check",
  "src/server/runtime.mjs",
  "src/server/index.mjs",
  "src/sidecar/index.mjs",
  "gui/panel.js",
], "syntax check");

const testFiles = fs.readdirSync(path.join(packageDir, "test"))
  .filter((file) => file.endsWith(".mjs"))
  .sort()
  .map((file) => path.join("test", file));
runNode(["--test", ...testFiles], "test suite");

const evidenceDir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-release-check-"));
let verification;
try {
  const output = execFileSync(
    process.execPath,
    [path.join(packageDir, "scripts/verify-package.mjs"), evidenceDir],
    { cwd: packageDir, encoding: "utf8" },
  );
  verification = JSON.parse(output.trim().split("\n").at(-1));
} finally {
  fs.rmSync(evidenceDir, { recursive: true, force: true });
}

console.log(JSON.stringify(verification, null, 2));
if (!verification.publicReleaseReady) {
  fail(`public release is not ready: ${verification.releaseBlockers.join(", ") || "unknown blockers"}`);
}
console.log("✔ release check passed");
