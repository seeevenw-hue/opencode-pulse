import fs from "node:fs";
import path from "node:path";
import { CURRENT_SCHEMA_VERSION, ensureSchema } from "./schema.mjs";

export function migrateDerivedStore(db, file, { backup = true } = {}) {
  const current = db.prepare("PRAGMA user_version").get().user_version || 0;
  if (current > CURRENT_SCHEMA_VERSION) throw new Error(`unsupported Pulse schema version: ${current}`);
  if (current === CURRENT_SCHEMA_VERSION) return { from: current, to: current, backup: null };
  let backupFile = null;
  const backupFiles = [];
  if (backup && fs.existsSync(file)) {
    backupFile = `${file}.v${current}.bak`;
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    fs.copyFileSync(file, backupFile);
    backupFiles.push(path.basename(backupFile));
  }
  db.exec("BEGIN");
  try {
    ensureSchema(db);
    db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION}`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { from: current, to: CURRENT_SCHEMA_VERSION, backup: backupFile ? path.basename(backupFile) : null, backups: backupFiles };
}
