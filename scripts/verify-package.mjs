import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "pulse-package-evidence-")));
fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-wp08-pack-"));
const packOutput = execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", tmp], { cwd: packageDir, encoding: "utf8" });
const pack = JSON.parse(packOutput)[0];
const tarball = path.join(tmp, pack.filename);
const extract = path.join(tmp, "extract");
fs.mkdirSync(extract);
execFileSync("tar", ["-xzf", tarball, "-C", extract]);
const root = path.join(extract, "package");
const files = execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
// npm deliberately excludes package-lock.json from packed artifacts. The lock is
// verified in the source package by the caller; the tarball must contain only
// the runtime package surface and not depend on the workspace.
const required = ["package/package.json", "package/src/", "package/public/", "package/gui/", "package/README.md", "package/docs/providers.md"];
const missing = required.filter((entry) => !files.some((file) => file === entry || file.startsWith(entry)));
const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const licenseFiles = files.filter((file) => /(^|\/)(license|copying|notice)(\.|$)/i.test(file));
const testFiles = files.filter((file) => file.startsWith("package/test/"));
const workspaceCoupling = files.some((file) => file.includes("node_modules/") || file.includes(".git/"));
const releaseBlockers = [];
if (!manifest.license || !licenseFiles.length) releaseBlockers.push("license");
if (missing.length) releaseBlockers.push("required-files");
if (workspaceCoupling) releaseBlockers.push("workspace-coupling");
if (testFiles.length) releaseBlockers.push("test-files");
const result = {
  tarball: pack.filename,
  bytes: pack.size,
  sha512: pack.integrity,
  files: files.length,
  requiredPresent: missing.length === 0,
  missing,
  testFiles,
  workspaceCoupling,
  dependencies: manifest.dependencies || {},
  packageLicense: manifest.license || null,
  licenseFiles,
  releaseBlockers,
  publicReleaseReady: releaseBlockers.length === 0,
};
fs.writeFileSync(path.join(outDir, "package.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
if (!result.requiredPresent || result.workspaceCoupling || result.testFiles.length) process.exitCode = 1;
