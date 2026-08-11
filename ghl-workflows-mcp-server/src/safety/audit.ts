import { appendFile } from "node:fs/promises";
import { AUDIT_LOG_PATH } from "../constants.js";
import type { AuditLogEntry } from "../types.js";

/**
 * Append-only JSONL write audit log (§9.4). Written on every write attempt,
 * including dry runs — this is the recovery record when something goes
 * wrong at 2am, so failures to write it must never be silently swallowed
 * into "the write didn't happen."
 */
export async function appendAuditLogEntry(entry: AuditLogEntry): Promise<void> {
  const line = `${JSON.stringify(entry)}\n`;
  await appendFile(AUDIT_LOG_PATH, line, { encoding: "utf8" });
}
