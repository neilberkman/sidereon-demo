// Two separate facts about the element sets on the page: when the files were
// retrieved (the refresh manifest's time and source) and how old the orbits in
// them are (every record's epoch). A file retrieved an hour ago can still hold
// a record whose epoch is days old, so neither stands in for the other.

export const STALE_DAYS = 3;
const DAY_MS = 86400000;

export interface RefreshManifest {
  refreshedAt: Date | null; // when the refresh job last wrote the files
  source: string; // "celestrak", "space-track.org (18 SDS)", ... or "unknown"
  fetched: Record<string, Date>; // per group, when that group was retrieved
}

export interface TleGroupAge {
  group: string; // file stem, e.g. "beidou"
  label: string; // display name, e.g. "BeiDou"
  records: number; // line-1/line-2 pairs in the file
  parsed: number; // records the engine accepted
  skipped: number; // records without a readable epoch or rejected by the engine
  oldest: Date | null; // oldest readable epoch
  newest: Date | null; // newest readable epoch
  staleCount: number; // epochs at least STALE_DAYS before the page loaded
}

function validDate(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d : null;
}

export function describeSources(sources: Record<string, string> | undefined): string {
  const values = Object.values(sources ?? {});
  if (!values.length) return "unknown";
  if (!values.includes("space-track")) {
    return values.every((v) => v === "celestrak") ? "celestrak" : Array.from(new Set(values)).join(" + ");
  }
  return values.every((v) => v === "space-track")
    ? "space-track.org (18 SDS)"
    : "celestrak + space-track.org (18 SDS)";
}

// The refresh job's manifest, read defensively: anything missing stays unknown
// instead of being filled with a default.
export function parseRefreshManifest(json: unknown): RefreshManifest {
  const data = (json && typeof json === "object" ? json : {}) as {
    refreshedAt?: unknown;
    sources?: Record<string, string>;
    fetched?: Record<string, unknown>;
  };
  const fetched: Record<string, Date> = {};
  for (const [group, value] of Object.entries(data.fetched ?? {})) {
    const d = validDate(value);
    if (d) fetched[group] = d;
  }
  return { refreshedAt: validDate(data.refreshedAt), source: describeSources(data.sources), fetched };
}

export const UNKNOWN_MANIFEST: RefreshManifest = { refreshedAt: null, source: "unknown", fetched: {} };

// Epoch of a TLE line 1 (columns 19-32, YYDDD.DDDDDDDD), or null if unreadable.
export function tleEpochFromLine1(line: string): Date | null {
  const ep = line.slice(18, 32).trim();
  if (!/^\d{5}(\.\d+)?$/.test(ep)) return null;
  const yy = Number(ep.slice(0, 2));
  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  const doy = Number(ep.slice(2));
  if (!Number.isFinite(doy) || doy < 1) return null;
  return new Date(Date.UTC(year, 0, 1) + (doy - 1) * DAY_MS);
}

// One pass over a group's text: every record's epoch, oldest and newest, and
// how many are at least STALE_DAYS old at `nowMs`. `parsed` is the number of
// records the engine accepted, so records it rejected count as skipped.
export function summarizeTleGroup(
  group: string,
  label: string,
  text: string,
  parsed: number,
  nowMs: number,
): TleGroupAge {
  const lines = text.split(/\r?\n/);
  let records = 0;
  let unreadable = 0;
  let oldest: Date | null = null;
  let newest: Date | null = null;
  let staleCount = 0;
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!lines[i].startsWith("1 ") || !lines[i + 1].startsWith("2 ")) continue;
    records++;
    const epoch = tleEpochFromLine1(lines[i]);
    i++;
    if (!epoch) {
      unreadable++;
      continue;
    }
    if (!oldest || epoch < oldest) oldest = epoch;
    if (!newest || epoch > newest) newest = epoch;
    if (nowMs - epoch.getTime() >= STALE_DAYS * DAY_MS) staleCount++;
  }
  return {
    group,
    label,
    records,
    parsed,
    skipped: Math.max(unreadable, records - parsed),
    oldest,
    newest,
    staleCount,
  };
}

// "2026-12-13 20:01 UTC"
export function utcMinute(d: Date): string {
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export interface FreshnessSummary {
  retrieval: string; // source and absolute refresh time
  age: string; // epoch span and the records at least STALE_DAYS old
  stale: boolean; // some record is at least STALE_DAYS old, or no epoch was readable
  detail: string; // per-group breakdown for a tooltip
}

// `manifest` is null while its request is still out: the record epochs are
// summarized at once and retrieval reads as loading until it arrives.
export function summarizeFreshness(manifest: RefreshManifest | null, groups: TleGroupAge[]): FreshnessSummary {
  const refreshed = manifest?.refreshedAt ? utcMinute(manifest.refreshedAt) : "unknown";
  const retrieval = manifest
    ? `TLE · SOURCE ${manifest.source.toUpperCase()} · REFRESHED ${refreshed}`
    : "TLE · SOURCE AND REFRESH TIME LOADING";

  const records = groups.reduce((n, g) => n + g.records, 0);
  const skipped = groups.reduce((n, g) => n + g.skipped, 0);
  const stale = groups.filter((g) => g.staleCount > 0);
  const staleTotal = stale.reduce((n, g) => n + g.staleCount, 0);
  const oldest = groups.map((g) => g.oldest).filter((d): d is Date => !!d).sort((a, b) => +a - +b)[0];
  const newest = groups.map((g) => g.newest).filter((d): d is Date => !!d).sort((a, b) => +b - +a)[0];

  const parts = [`${records} RECORDS`];
  parts.push(oldest && newest ? `EPOCHS ${utcMinute(oldest)} → ${utcMinute(newest)}` : "EPOCHS UNKNOWN");
  parts.push(
    staleTotal
      ? `${staleTotal} AT LEAST ${STALE_DAYS} DAYS OLD (${stale.map((g) => `${g.label.toUpperCase()} ${g.staleCount}`).join(", ")})`
      : `NONE ${STALE_DAYS}+ DAYS OLD`,
  );
  if (skipped) parts.push(`${skipped} SKIPPED`);

  const detail = groups
    .map((g) => {
      const fetched = manifest?.fetched[g.group];
      const span = g.oldest && g.newest ? `epochs ${utcMinute(g.oldest)} to ${utcMinute(g.newest)}` : "no readable epoch";
      return (
        `${g.label}: ${g.records} records, ${span}, ${g.staleCount} at least ${STALE_DAYS} days old` +
        `${g.skipped ? `, ${g.skipped} skipped` : ""}; retrieved ${fetched ? utcMinute(fetched) : manifest ? "unknown" : "loading"}`
      );
    })
    .join("\n");

  return { retrieval, age: parts.join(" · "), stale: staleTotal > 0 || !oldest, detail };
}
