import { ALLOWED_LOCATIONS_ENV } from "../constants.js";
import { LocationNotAllowedError } from "../types.js";

function readAllowlist(): readonly string[] {
  const raw = process.env[ALLOWED_LOCATIONS_ENV];
  if (!raw || raw.trim().length === 0) {
    return [];
  }
  return raw
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
}

/**
 * Refuses writes to any location outside GHL_ALLOWED_LOCATIONS when that
 * env var is set. An empty/unset allowlist means "no restriction" — the
 * operator is expected to set this during initial rollout (§9.2).
 */
export function assertLocationAllowed(locationId: string): void {
  const allowed = readAllowlist();
  if (allowed.length === 0) {
    return;
  }
  if (!allowed.includes(locationId)) {
    throw new LocationNotAllowedError(locationId, allowed);
  }
}

export function isAllowlistConfigured(): boolean {
  return readAllowlist().length > 0;
}
