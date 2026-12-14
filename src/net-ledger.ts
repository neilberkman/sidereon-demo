// Request accounting for the page. Each exhibit fetches its own data files,
// some only when its panel first comes into view, so "no requests after load"
// is not the test. Instead every listed data file (and the engine's
// WebAssembly binary) is expected exactly once from the page's own origin; any
// other request, including one for the same path from another origin, or a
// second request for one of them, is unexpected.

export const EXHIBIT_ASSETS: ReadonlySet<string> = new Set([
  "/data/tle-refresh.json",
  "/data/gps-ops.tle",
  "/data/galileo.tle",
  "/data/glo-ops.tle",
  "/data/beidou.tle",
  "/data/land110.json",
  "/data/countries110.json",
  "/data/states50.json",
  "/data/abmf_obs.rnx",
  "/data/abmf_nav.rnx",
  "/data/track-cleanup-gsdc-mtv.json",
  "/data/global.ionex",
  "/data/rtk/GBM0MGXRAP_20201770000_01D_05M_ORB_24epoch.sp3",
  "/data/rtk/WTZR00DEU_R_20201770000_01D_30S_MO_40epoch.rnx",
  "/data/rtk/WTZZ00DEU_R_20201770000_01D_30S_MO_40epoch.rnx",
]);

export class FetchLedger {
  private readonly fetched = new Set<string>();
  readonly unexpected: string[] = [];

  // Record one request, resolved against the page's URL `base`; true when it
  // is an expected first fetch.
  record(url: string, base: string): boolean {
    const target = new URL(url, base);
    const path = target.pathname;
    const sameOrigin = target.origin === new URL(base).origin;
    // The engine's WebAssembly binary has a hashed name in a build.
    const listed = sameOrigin && (EXHIBIT_ASSETS.has(path) || path.endsWith(".wasm"));
    if (listed && !this.fetched.has(path)) {
      this.fetched.add(path);
      return true;
    }
    this.unexpected.push(url);
    return false;
  }

  assets(): string[] {
    return Array.from(this.fetched);
  }
}

export type ExhibitState = "ready" | "failed" | undefined;

// What a panel's pill says: LOADING until its exhibit has its inputs, then
// COMPUTED IN THIS TAB, UNAVAILABLE if the inputs could not load, and the count
// of unexpected requests whenever there are any.
export function pillText(state: ExhibitState, unexpectedCount: number): string {
  if (unexpectedCount) return `NET ${unexpectedCount} UNEXPECTED`;
  if (state === "ready") return "COMPUTED IN THIS TAB";
  if (state === "failed") return "UNAVAILABLE";
  return "LOADING";
}

// What a panel shows where its result will appear while it has none: the
// reason its inputs could not load once they have failed, otherwise its
// pending text. Panels redraw when they scroll into view, on resize and on
// their controls; taking the text from here keeps a failure stated through
// every redraw.
export function awaitingText(state: ExhibitState, failure: string | undefined, pending: string): string {
  return state === "failed" && failure !== undefined ? failure : pending;
}
