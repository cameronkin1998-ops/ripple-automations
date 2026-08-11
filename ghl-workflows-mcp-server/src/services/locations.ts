import { z } from "zod";
import { LOCATION_CACHE_TTL_MS } from "../constants.js";
import { AmbiguousLocationError, LocationNotFoundError, type Location } from "../types.js";
import type { GHLHttpClient } from "./client.js";

// The exact response envelope for agency location listing has not been
// captured yet (only the workflow payload captures in §6 are formally
// blocked, but this shape is equally unconfirmed). We validate defensively
// and fail loudly on a shape mismatch rather than silently returning
// nonsense — see §1, risk 4 ("schema drift is the expected failure mode").
const locationsResponseSchema = z.object({
  locations: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
    }),
  ),
});

export class LocationResolver {
  private cache: { readonly fetchedAtMs: number; readonly locations: readonly Location[] } | null =
    null;

  constructor(
    private readonly client: GHLHttpClient,
    private readonly agencyId: string,
  ) {}

  async listLocations(): Promise<readonly Location[]> {
    if (this.cache && Date.now() - this.cache.fetchedAtMs < LOCATION_CACHE_TTL_MS) {
      return this.cache.locations;
    }

    const raw = await this.client.request<unknown>({
      method: "GET",
      path: `/locations/search?companyId=${encodeURIComponent(this.agencyId)}`,
    });

    const parsed = locationsResponseSchema.safeParse(raw);
    if (!parsed.success) {
      throw new Error(
        `Location list response did not match the expected shape (field: ` +
          `${parsed.error.issues[0]?.path.join(".") ?? "unknown"}). GHL may have changed ` +
          `this endpoint's response format.`,
      );
    }

    const locations = parsed.data.locations.map((l) => ({ id: l.id, name: l.name }));
    this.cache = { fetchedAtMs: Date.now(), locations };
    return locations;
  }

  /** Exact ID match short-circuits; otherwise case-insensitive fuzzy name match. */
  async resolveLocation(nameOrId: string): Promise<Location> {
    const locations = await this.listLocations();

    const exactId = locations.find((l) => l.id === nameOrId);
    if (exactId) {
      return exactId;
    }

    const query = nameOrId.trim().toLowerCase();
    const matches = locations.filter((l) => l.name.toLowerCase().includes(query));

    if (matches.length === 1) {
      return matches[0]!;
    }
    if (matches.length === 0) {
      throw new LocationNotFoundError(nameOrId);
    }
    // Ambiguity is an error, never a guess (§4) — writing into the wrong
    // client's sub-account is the worst realistic failure of this server.
    throw new AmbiguousLocationError(nameOrId, matches);
  }

  invalidateCache(): void {
    this.cache = null;
  }
}
