#!/usr/bin/env node
import { reconcileDerived } from "../monitor/reconcile.mjs";

const args = process.argv.slice(2);
function option(name, fallback = null) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] || fallback : fallback;
}
const repair = args.includes("--repair");
try {
  const result = reconcileDerived({ derivedDb: option("--db"), sourceDb: option("--source"), repair, since: option("--since", "0") });
  process.stdout.write(`${JSON.stringify({ ...result, mode: repair ? "repair" : "check" })}\n`);
  process.exitCode = result.consistent ? 0 : 2;
} catch (error) {
  process.stderr.write(`${String(error?.message || error)}\n`);
  process.exitCode = 1;
}
