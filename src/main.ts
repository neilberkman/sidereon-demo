// SIDEREON marketing site. The page is about the engine and its polyglot reach:
// one reference-validated Rust GNSS + astrodynamics core, reachable from Rust,
// Python, C, Go, Elixir, and WebAssembly. The live globe is the featured spectacle
// that pulls a visitor in; the in-browser solver is one showcase section proving
// the WASM interface runs the whole engine client-side. Every number in the live
// section comes from the WASM engine running in the tab.

import "./style.css";
import * as Comlink from "comlink";
import {
  TrackFilter,
  TrackRtsHistoryBuilder,
  smoothTrackRts,
} from "@neilberkman/sidereon";
import {
  ENGINE_WASM_URL,
  initEngine,
  loadEngineModule,
  parseTleFile,
  okFetch,
  nowMicros,
  primeGroundTrack,
  fetchAbmfFiles,
  ABMF_NAV_URL,
  loadSppData,
  solveSppConfigs,
  loadTecField,
  slantDelayM,
  subSolarLL,
  recoverOrbit,
  loadRtkAssets,
  solveRtkDemo,
  type Sat,
  type SppData,
  type DualSolve,
  type SppResult,
  type TecField,
  type VisibleSat,
  type OrbitRecovery,
  type OrbitElements,
  type RtkAssetBundle,
  type RtkDemoResult,
} from "./engine";
import type {
  ObserveWorkerApi,
  ObserveResult,
  ObserveTrack,
  ObservePass,
  TleSource,
  CoverageResult,
  ConjunctionHit,
} from "./worker";
import { Globe } from "./globe";
import { setupAttitudePanel } from "./attitude-panel";
import { setupGuide } from "./guide";
import { Skyplot, type SkyPoint, type SkyArc } from "./skyplot";
import { CONSTELLATION, turbo, turboCss, type Constellation } from "./colors";
import {
  LANGUAGES,
  CAPABILITIES,
  highlight,
  splitFold,
  stripFold,
  type LangId,
  type CapId,
} from "./snippets";
import { passTimingLabel } from "./pass-labels";
import { FetchLedger, awaitingText, pillText } from "./net-ledger";
import { VALID_CARDS, validationCardHtml } from "./validation-cards";
import {
  UNKNOWN_MANIFEST,
  elementSetSources,
  parseRefreshManifest,
  summarizeFreshness,
  summarizeTleGroup,
  utcMinute,
  type RefreshManifest,
  type TleGroupAge,
} from "./tle-freshness";
import {
  CORR_KEYS,
  SolveCache,
  compareSolves,
  computeCell,
  computeLabel,
  corrLabelFor,
  fmtLen,
  hasCorrectedStage,
  shiftNote,
  type CorrKey,
} from "./solve-compare";
import {
  advanceTrackReplay,
  createTrackReplayState,
  markTrackReplaySmoothed,
  restartTrackReplay,
  setTrackReplayPlaying,
  setTrackReplaySpeed,
  type TrackReplayState,
} from "./track-replay";
import {
  beginSolveScatterTransition,
  buildSolveScatterPoints,
  interpolateSolveScatterTransition,
  type SolveScatterKey,
  type SolveScatterPoint,
  type SolveScatterTransition,
} from "./solve-scatter";
import {
  advanceRtkPanelPhase,
  beginRtkPanelRun,
  buildRtkConvergencePoints,
  completeRtkPanelRun,
  createRtkPanelState,
  failRtkPanelRun,
  type RtkConvergencePoint,
  type RtkPanelState,
} from "./rtk-panel";

const $ = (id: string) => document.getElementById(id)!;
function onIdle(fn: () => void, timeout = 1500): void {
  if ("requestIdleCallback" in window) {
    (window as unknown as { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number })
      .requestIdleCallback(fn, { timeout });
  } else {
    globalThis.setTimeout(fn, Math.min(timeout, 900));
  }
}

// ---- network accounting ----------------------------------------------------
// Each exhibit fetches its own data files once, some only when its panel first
// comes into view, and the engine fetches its binary once; any other request
// is unexpected and shown on the pills. Solves and re-solves never fetch.
const fetchLedger = new FetchLedger(ENGINE_WASM_URL);
const unexpectedFetches = fetchLedger.unexpected;
const realFetch = window.fetch.bind(window);
window.fetch = ((...args: Parameters<typeof fetch>) => {
  const target = args[0];
  const url = typeof target === "string" ? target : target instanceof URL ? target.href : target.url;
  if (!fetchLedger.record(url, window.location.href)) {
    console.warn("[sidereon] unexpected fetch:", url);
    updateNetPill();
  }
  return realFetch(...args);
}) as typeof fetch;
(window as unknown as { __sidereonNet?: unknown }).__sidereonNet = {
  assets: () => fetchLedger.assets(),
  unexpected: () => unexpectedFetches.slice(),
};

// Which exhibits have their inputs, and which could not load them and why. A
// pill says "COMPUTED IN THIS TAB" once its exhibit is ready and nothing
// unexpected was fetched.
type Exhibit = "constellation" | "solve" | "track" | "rtk" | "tec";
const exhibitState = new Map<Exhibit, "ready" | "failed">();
const exhibitFailure = new Map<Exhibit, string>();
function markExhibit(exhibit: Exhibit, state: "ready" | "failed", failure?: string): void {
  exhibitState.set(exhibit, state);
  if (failure !== undefined) exhibitFailure.set(exhibit, failure);
  updateNetPill();
  refreshOverlayFor(exhibit);
}
function exhibitAwaiting(exhibit: Exhibit, pending: string): string {
  return awaitingText(exhibitState.get(exhibit), exhibitFailure.get(exhibit), pending);
}
function netNote(): string {
  return unexpectedFetches.length
    ? `COMPUTED IN THIS TAB · ${unexpectedFetches.length} UNEXPECTED NETWORK REQUEST${unexpectedFetches.length === 1 ? "" : "S"}`
    : "COMPUTED IN THIS TAB";
}
function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// The SGP4 work runs in Web Workers so it never blocks paint. Animation gets a
// dedicated worker; live observer/lab work, click bursts, and pass scans each have
// separate queues so slow observer or lab jobs cannot sit in front of dot updates.
function createObserveWorker() {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  return { worker, api: Comlink.wrap<ObserveWorkerApi>(worker) };
}
// Start a worker on the element sets with the engine the page has compiled.
async function startWorker(api: Comlink.Remote<ObserveWorkerApi>): Promise<number> {
  return api.init(tleSources, await loadEngineModule());
}
const animationWorker = createObserveWorker();
const animationApi = animationWorker.api;
const sceneWorker = createObserveWorker();
const observeApi = sceneWorker.api;
let clickWorker = createObserveWorker();
let clickWorkerReady: Promise<number> | null = null;
let passWorker = createObserveWorker();
let passWorkerReady: Promise<number> | null = null;

function ensureClickWorkerReady(): Promise<number> {
  if (!clickWorkerReady) {
    clickWorkerReady = startWorker(clickWorker.api).catch((e) => {
      clickWorkerReady = null;
      throw e;
    });
  }
  return clickWorkerReady;
}

function resetClickWorker(): void {
  clickWorker.worker.terminate();
  clickWorker = createObserveWorker();
  clickWorkerReady = null;
}

function ensurePassWorkerReady(): Promise<number> {
  if (!passWorkerReady) {
    passWorkerReady = startWorker(passWorker.api).catch((e) => {
      passWorkerReady = null;
      throw e;
    });
  }
  return passWorkerReady;
}

function resetPassWorker(): void {
  passWorker.worker.terminate();
  passWorker = createObserveWorker();
  passWorkerReady = null;
}

let sats: Sat[] = [];
const tleSources: TleSource[] = [];
let globe: Globe;
let sppData: SppData | null = null;
let rtkAssets: RtkAssetBundle | null = null;
let tecField: TecField | null = null;
let showAttitudeSamples: ReturnType<typeof setupAttitudePanel>;
let observer: { lat: number; lon: number } | null = null;
let visible: VisibleSat[] = [];
let lastDual: DualSolve | null = null;
// Day-night terminator overlay state. When on, the render-loop tick refreshes the
// sub-solar point so the gold marker + terminator ring track the live UTC clock.
let terminatorOn = false;

// Elevation mask (degrees). Drives BOTH the skyplot (mask ring + "ABOVE MASK"
// count) and the SPP solve (drops below-mask satellites from the active fix).
// DEFAULT_MASK seeds the first render before the slider is read; the live value
// is the reactive `maskDeg`, set from the SOLVE-panel slider.
const DEFAULT_MASK = 10;
let maskDeg = DEFAULT_MASK;

const CELESTRAK_GROUPS: { file: string; group: string; constellation: Constellation }[] = [
  { file: "gps-ops", group: "gps-ops", constellation: "GPS" },
  { file: "galileo", group: "galileo", constellation: "GAL" },
  { file: "glo-ops", group: "glo-ops", constellation: "GLO" },
  { file: "beidou", group: "beidou", constellation: "BDS" },
];

type TleLoadMode = "daily";
interface LoadedTleSource extends TleSource {
  file: string;
  group: string;
  mode: TleLoadMode;
  error?: string;
}

function validateTleText(text: string, label: string): string {
  const count = text.split(/\r?\n/).filter((l) => l.startsWith("1 ")).length;
  if (count < 3) throw new Error(`${label} returned ${count} element records`);
  return text;
}

// Retrieval and orbital age are reported separately: the refresh manifest says
// when and from where the files were fetched; each record's epoch says how old
// its orbit is. The manifest does not hold up the element sets: it is applied
// to the footer whenever it arrives (null until its request settles).
let tleManifest: RefreshManifest | null = null;
let tleAges: TleGroupAge[] = [];
const CONSTELLATION_LABEL: Record<Constellation, string> = {
  GPS: "GPS",
  GAL: "Galileo",
  GLO: "GLONASS",
  BDS: "BeiDou",
};

// The manifest and the element-set files change twice a day under fixed URLs,
// so the browser revalidates them on every page load (`no-cache`) instead of
// reusing a cached copy for as long as the CDN's max-age allows. Hashed build
// assets keep their long caching.
const REVALIDATE: RequestInit = { cache: "no-cache" };

async function loadTleRefreshManifest(): Promise<void> {
  try {
    const r = await okFetch("/data/tle-refresh.json", REVALIDATE);
    tleManifest = parseRefreshManifest(await r.json());
  } catch {
    tleManifest = UNKNOWN_MANIFEST;
  }
  if (exhibitState.get("constellation") === "ready") {
    updateTleFreshnessFoot();
    refreshGlobeOverlay();
  }
}

async function fetchBundledTle(file: string): Promise<string> {
  return validateTleText(await (await okFetch(`/data/${file}.tle`, REVALIDATE)).text(), file);
}

async function loadTleSource(entry: (typeof CELESTRAK_GROUPS)[number]): Promise<LoadedTleSource> {
  // Element sets ship with the site and a scheduled job refreshes them from
  // CelesTrak twice a day, so CelesTrak sees a few fetches per day instead of
  // one per page load (their usage guidance; per-visitor gp.php traffic gets an
  // IP throttled). The footer reports retrieval time and record epochs apart.
  const text = await fetchBundledTle(entry.file);
  return { ...entry, text, mode: "daily" };
}

function updateTleFreshnessFoot(): void {
  const foot = $("legend-foot");
  const summary = summarizeFreshness(tleManifest, tleAges);
  const retrieval = document.createElement("span");
  retrieval.className = "foot-line";
  retrieval.textContent = summary.retrieval;
  const age = document.createElement("span");
  age.className = "foot-line";
  age.textContent = summary.age;
  foot.replaceChildren(retrieval, age);
  foot.title = summary.detail;
  foot.classList.toggle("stale", summary.stale);
}

// SOLVE-panel interactive state: which atmosphere corrections are engaged in the
// real WASM solve. Defaults to BOTH so the panel opens on the corrected fix.
let solveCorrKey: CorrKey = "both";
let solveScatterPoints: SolveScatterPoint[] = [];
let solveScatterTransition: SolveScatterTransition | null = null;
let solveScatterRaf = 0;
let lastSolveConfigResults: Record<CorrKey, SppResult> | null = null;
// All four configurations per elevation mask, solved once and kept, so the
// correction buttons and a return to an earlier mask show stored results.
const solveCache = new SolveCache<SppData, Record<CorrKey, SppResult>>();
// A column's full label: correction set plus the elevation mask actually applied
// to that result (not the live slider), so a result shown while the slider moves
// is never labelled with a mask it was not solved at.
function activeLabelFor(r: SppResult): string {
  return `${corrLabelFor(r.corrections)} · MASK ${r.elevationMaskDeg}°`;
}

// Satellites whose elevation the engine could not resolve at reception. The
// mask keeps them, so the page says so wherever it reports satellites used.
function unresolvedNote(): string {
  const n = sppData?.unresolvedElevations.length ?? 0;
  if (!n) return "";
  return ` · ${n} without a resolved elevation (${sppData!.unresolvedElevations.join(", ")}), kept by the mask`;
}

// The featured skyplot (live panel) and an optional fullscreen twin. Both are
// fed the same real az/el points + computed pass arcs.
let skyPanel: Skyplot | null = null;
let ovSky: Skyplot | null = null;
let skyArcs: SkyArc[] = [];

function setCrumb(_s: string): void {
  /* status routing is silent on the marketing surface; kept for call sites */
}

// ---- error surfacing -------------------------------------------------------
function showError(context: string, err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  const toast = $("err-toast");
  toast.hidden = false;
  toast.textContent = `⚠ ${context}: ${msg}`;
  console.error(`[sidereon] ${context}`, err);
}

// ---- startup ---------------------------------------------------------------
// The page's own HTML (headline, install line, language examples, capabilities,
// validation) is usable at once; there is no blocking overlay. Each exhibit
// loads its own inputs and reports its own status, and a failure is shown only
// in the panels that need the missing piece. Nothing waits on a timer.
async function boot() {
  // Single-sourced from the actual installed @neilberkman/sidereon version.
  $("ver-badge").textContent = `v${__SIDEREON_VERSION__}`;
  try {
    await initEngine();
  } catch (e) {
    engineUnavailable(e);
    return;
  }
  $("wasm-badge").textContent = "WASM · HOT";
  $("wasm-badge").classList.add("hot");
  ($("term-toggle") as HTMLInputElement).disabled = false;

  // The attitude panel computes when it first scrolls into view, in the scene
  // worker, from the ABMF broadcast navigation file alone. The solve reads the
  // same bytes; each file is fetched once.
  const abmfFiles = fetchAbmfFiles();
  const sppLoad = loadSppData(abmfFiles);
  const attitudeInputs = (nav: Promise<ArrayBuffer>): Promise<void> => {
    const ready = nav.then(
      (bytes) => observeApi.initAttitude(new Uint8Array(bytes)),
      (e) => {
        throw new Error(`ABMF broadcast navigation unavailable: ${errorText(e)}`);
      },
    );
    ready.catch(() => {}); // reported by the panel when it asks
    return ready;
  };
  let attitudeReady = attitudeInputs(abmfFiles.nav);
  showAttitudeSamples = setupAttitudePanel(async (satellite, onProgress, retry) => {
    // A retry after the navigation file failed requests it once more.
    if (retry && (await attitudeReady.then(() => false, () => true))) {
      fetchLedger.allowRetry(ABMF_NAV_URL, window.location.href);
      attitudeReady = attitudeInputs(okFetch(ABMF_NAV_URL).then((r) => r.arrayBuffer()));
    }
    await attitudeReady;
    return observeApi.attitudeDay(satellite, await loadEngineModule(), Comlink.proxy(onProgress));
  }, (satellite) => void observeApi.wantAttitude(satellite).catch(() => {}));

  setupLazyExhibits();
  await Promise.allSettled([startSolve(sppLoad), startConstellation()]);
}

// The WebAssembly engine did not start: every computed panel says so, and the
// static sections (examples, capabilities, validation) stay as they are.
function engineUnavailable(err: unknown): void {
  const msg = `WebAssembly engine unavailable: ${errorText(err)}`;
  showError("engine failed to start", err);
  $("wasm-badge").textContent = "WASM · UNAVAILABLE";
  solveUnavailable(msg);
  constellationUnavailable(msg);
  trackUnavailable(msg);
  rtkUnavailable(msg);
  tecUnavailable(msg);
  const status = document.getElementById("attitude-status");
  if (status) {
    status.textContent = msg;
    status.classList.add("is-error");
  }
}

async function startSolve(load: Promise<SppData>): Promise<void> {
  try {
    sppData = await load;
    runSolve();
    markExhibit("solve", "ready");
  } catch (e) {
    showError("ABMF recording unavailable", e);
    solveUnavailable(`ABMF recording unavailable: ${errorText(e)}`);
  }
}

function solveUnavailable(msg: string): void {
  const text = document.createElement("span");
  text.className = "err";
  text.textContent = msg;
  $("solve-headline").replaceChildren(text);
  const hero = document.getElementById("hero-readout");
  if (hero) {
    const line = document.createElement("div");
    line.className = "hr-pos";
    line.textContent = msg;
    hero.replaceChildren(hero.querySelector(".hr-label") ?? "", line);
  }
  document.querySelectorAll<HTMLButtonElement>("#solve-corr .seg-btn").forEach((b) => (b.disabled = true));
  ($("solve-mask") as HTMLInputElement).disabled = true;
  markExhibit("solve", "failed", msg);
}

// Element sets, workers and the globe. The four groups are fetched together and
// processed in a fixed order; a group that fails to load is reported and the
// others are still shown.
async function startConstellation(): Promise<void> {
  try {
    void loadTleRefreshManifest();
    const groups = await Promise.allSettled(CELESTRAK_GROUPS.map((entry) => loadTleSource(entry)));
    const loadedAtMs = Date.now();
    const missing: string[] = [];
    groups.forEach((group, i) => {
      const entry = CELESTRAK_GROUPS[i];
      if (group.status === "rejected") {
        missing.push(CONSTELLATION_LABEL[entry.constellation]);
        console.warn(`[sidereon] ${entry.file} element sets unavailable`, group.reason);
        return;
      }
      const src = group.value;
      tleSources.push({ text: src.text, constellation: src.constellation });
      const parsed = parseTleFile(src.text, src.constellation);
      sats = sats.concat(parsed);
      tleAges.push(
        summarizeTleGroup(src.file, CONSTELLATION_LABEL[src.constellation], src.text, parsed.length, loadedAtMs),
      );
    });
    if (!sats.length) throw new Error("no element-set file loaded");

    // Hand the same raw element-set text to the workers so each parses its own
    // Sat array (wasm Tle handles can't be shared) and warms its wasm engine.
    // The animation and live/lab workers are awaited; click/pass workers warm in
    // parallel.
    const animationReady = startWorker(animationApi);
    const sceneReady = startWorker(observeApi);
    void ensureClickWorkerReady().catch((e) => console.warn("[sidereon] click worker warmup failed", e));
    void ensurePassWorkerReady().catch((e) => console.warn("[sidereon] pass worker warmup failed", e));

    globe = new Globe($("globe-host"));
    globe.setStatic(staticMotion);
    globe.onDragChange = (dragging) => document.body.classList.toggle("globe-dragging", dragging);
    placeStation();
    (window as unknown as { __sidereonGlobe?: unknown }).__sidereonGlobe = { state: () => globe.debugState() };
    // Coastlines and the reverse-geocode outlines arrive when they arrive; the
    // globe does not wait for them.
    okFetch("/data/land110.json")
      .then((r) => r.json())
      .then((land) => globe.addCoastlines(land))
      .catch((e) => console.warn("[sidereon] coastlines unavailable", e));
    okFetch("/data/countries110.json").then((r) => r.json()).then((c) => (countries = c)).catch(() => {});
    okFetch("/data/states50.json").then((r) => r.json()).then((s) => (states = s)).catch(() => {});

    await Promise.all([animationReady, sceneReady]);
    const now = new Date();
    globe.setTime(now);
    globe.setSats(sats, nowMicros(now), false);
    // Seed the first constellation frame (dots + trails) from the worker, then
    // show the globe — no SGP4 runs on the main thread.
    await animateConstellation(now, true);
    $("globe-host").classList.add("ready");
    if (($("tec-toggle") as HTMLInputElement).checked) toggleTec(true);

    $("sat-count").textContent = String(sats.length);
    $("hero-foot-sats").textContent = `${sats.length} satellites tracked live`;
    skyPanel = new Skyplot($("skyplot") as HTMLCanvasElement, maskDeg);
    skyPanel.setStatic(staticMotion);
    updateSkyLoopState();
    buildLegend(missing);
    updateTleFreshnessFoot();
    buildLabControls(); // populate the conjunction + IOD satellite pickers

    startLoop();
    setObserver(37.7749, -122.4194); // a default observer so the skyplot is alive
    globe.onPick = (lat, lon) => setObserver(lat, lon, true);
    // The hero is at the top on load: pull the globe into the right stage now, so
    // the split reads correctly before the user touches anything.
    setHeroGlobe(true);
    // Lab panels prefill when each first scrolls into view.
    setupLabPrefill();
    if (new URLSearchParams(window.location.search).has("perf")) {
      (window as unknown as { __sidereonPerf?: { setObserver: (lat: number, lon: number) => void } })
        .__sidereonPerf = { setObserver: (lat, lon) => setObserver(lat, lon, true) };
    }
    markExhibit("constellation", "ready");
    onIdle(() => globe.buildOrbitRings(nowMicros(new Date())), 1800);
  } catch (e) {
    showError("constellation unavailable", e);
    constellationUnavailable(`element sets unavailable: ${errorText(e)}`);
  }
}

function constellationUnavailable(msg: string): void {
  const muted = (text: string) => {
    const d = document.createElement("div");
    d.className = "muted";
    d.textContent = text;
    return d;
  };
  $("legend-body").replaceChildren(muted(msg));
  $("legend-foot").textContent = "TLE · NOT LOADED";
  $("hero-foot-sats").textContent = "constellation unavailable";
  for (const id of ["obs-coords", "live-obs-coords"]) $(id).textContent = `observer unavailable: ${msg}`;
  $("pass-list").replaceChildren(muted("passes need the element sets"));
  $("coverage-stats").textContent = `coverage unavailable: ${msg}`;
  $("conj-out").replaceChildren(muted(`screen unavailable: ${msg}`));
  $("iod-out").replaceChildren(muted(`orbit recovery unavailable: ${msg}`));
  for (const id of ["coverage-mask", "conj-a", "conj-window", "iod-sat", "iod-step"]) {
    ($(id) as HTMLInputElement | HTMLSelectElement).disabled = true;
  }
  markExhibit("constellation", "failed", msg);
}

// Panels whose data files are loaded the first time the panel comes within
// 300 px of the viewport, once, as the attitude panel does. A load failure is
// stated in that panel (and its pill) only, not in the page-wide error banner,
// which would stay on screen over unrelated panels.
function loadOnFirstView(id: string, load: () => Promise<void>): void {
  const el = document.getElementById(id);
  if (!el) return;
  const io = new IntersectionObserver(
    (entries, obs) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      obs.disconnect();
      void load();
    },
    { rootMargin: "300px 0px" },
  );
  io.observe(el);
}

function setupLazyExhibits(): void {
  loadOnFirstView("track-cleanup-panel", async () => {
    try {
      await loadTrackCleanupData();
      markExhibit("track", "ready");
      // The buttons start disabled in the page: a click before the track arrives would do nothing.
      for (const id of ["track-play", "track-restart"]) ($(id) as HTMLButtonElement).disabled = false;
      renderTrackPanel();
      startTrackLoop();
    } catch (e) {
      console.warn("[sidereon] phone track unavailable", e);
      trackUnavailable(`track unavailable: ${errorText(e)}`);
    }
  });
  loadOnFirstView("rtk-panel", async () => {
    try {
      // Run RTK starts disabled in the page and renderRtkPanel enables it once the inputs are here.
      rtkAssets = await loadRtkAssets();
      markExhibit("rtk", "ready");
      renderRtkPanel();
    } catch (e) {
      console.warn("[sidereon] RTK assets unavailable", e);
      rtkUnavailable(`RTK inputs unavailable: ${errorText(e)}`);
    }
  });
  loadOnFirstView("tec-panel", async () => {
    try {
      tecField = await loadTecField();
      drawTecMap(tecField, $("tec-map") as HTMLCanvasElement, $("tec-scale"));
      $("tec-stats").textContent = "Global VTEC map ready";
      ($("tec-toggle") as HTMLInputElement).disabled = false;
      markExhibit("tec", "ready");
    } catch (e) {
      console.warn("[sidereon] IONEX load failed", e);
      tecUnavailable(`IONEX data unavailable: ${errorText(e)}`);
    }
  });
}

function trackUnavailable(msg: string): void {
  markExhibit("track", "failed", msg);
  $("track-progress").textContent = msg;
  for (const id of ["track-play", "track-restart"]) ($(id) as HTMLButtonElement).disabled = true;
}

function rtkUnavailable(msg: string): void {
  markExhibit("rtk", "failed", msg);
  ($("rtk-run") as HTMLButtonElement).disabled = true;
  $("rtk-baseline").textContent = msg;
}

function tecUnavailable(msg: string): void {
  $("tec-stats").textContent = msg;
  ($("tec-toggle") as HTMLInputElement).disabled = true;
  markExhibit("tec", "failed", msg);
}

function buildLegend(missing: string[] = []) {
  const body = $("legend-body");
  const counts: Record<string, number> = {};
  for (const s of sats) counts[s.constellation] = (counts[s.constellation] || 0) + 1;
  body.innerHTML = (Object.keys(CONSTELLATION) as Constellation[])
    .map(
      (c) => `<div class="legend-row">
        <span class="sw" style="background:${CONSTELLATION[c].css};box-shadow:0 0 8px ${CONSTELLATION[c].css}"></span>
        <span class="nm">${CONSTELLATION[c].full}</span>
        <span class="ct">${missing.includes(CONSTELLATION_LABEL[c]) ? "not loaded" : counts[c] || 0}</span></div>`,
    )
    .join("");
}

// ---- motion: rotating or static --------------------------------------------
// Static mode follows the visitor's reduced-motion setting until they use the
// toggle in the globe controls. It stops the globe's idle spin, drag inertia,
// camera tweens and pulses, the skyplot sweep and the pulsing status dots, and
// the globe then redraws for satellite updates (4 Hz) instead of at 30 fps.
const reducedMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
let staticMotion = reducedMotion?.matches ?? false;
let motionChosen = false;
function applyMotion(): void {
  document.body.classList.toggle("motion-static", staticMotion);
  globe?.setStatic(staticMotion);
  skyPanel?.setStatic(staticMotion);
  ovSky?.setStatic(staticMotion);
  const button = document.getElementById("gz-motion");
  if (button) {
    button.setAttribute("aria-pressed", String(staticMotion));
    button.title = staticMotion ? "Static globe is on: press to rotate it" : "Static globe: press to stop the rotation";
  }
  markGlobeFramingDirty();
}

// ---- render loop + HUD clock ----------------------------------------------
let lastProp = 0;
let liveTickCount = 0;
let globeFramingDirty = true;
let skyPanelVisible = false;

function markGlobeFramingDirty(): void {
  globeFramingDirty = true;
}

function updateSkyLoopState(): void {
  const hidden = document.hidden;
  if (!hidden && !overlayPanel && skyPanelVisible) skyPanel?.start();
  else skyPanel?.stop();

  if (!hidden && overlayPanel === "sky") ovSky?.start();
  else ovSky?.stop();
}

// Continuous constellation animation, off the main thread. The worker propagates
// every satellite (dots) and, every 8th tick (~2 s), rebuilds the comet trails;
// the main thread only uploads the returned typed arrays to the GPU — zero SGP4
// here, so idle/scroll no longer hitch. An in-flight guard drops overlapping
// ticks (mirrors refreshObserverLive); `force` seeds the first frame, bypassing
// the guard and forcing a trail rebuild.
let animBusy = false;
let animTrailTick = 0;
async function animateConstellation(now: Date, force = false): Promise<void> {
  if (animBusy && !force) return;
  animBusy = true;
  try {
    const includeTrails = force || animTrailTick % 8 === 0;
    const data = await animationApi.animation(nowMicros(now), includeTrails);
    globe.setSatPositions(data.satPos);
    if (data.trails) globe.setTrailsFromBuffers(data.trails);
    animTrailTick++;
  } catch (e) {
    showError("constellation animation failed", e);
  } finally {
    animBusy = false;
  }
}

function startLoop() {
  let raf = 0;
  let globeOnscreen = true;
  // Throttle the whole frame (globe repaint + per-frame scroll framing reads) on
  // touch devices. iOS runs the rAF callback at 60 (and ProMotion at up to 120)
  // Hz; the WebGL globe does not need that, and pinning it lower frees the main
  // thread during scroll (less "tug") and the GPU during steady auto-rotate. The
  // 250ms property cadence below is unaffected (40fps >> 4Hz). Desktop is uncapped.
  // Everywhere, the steady state (only the slow auto-rotation and the 4 Hz
  // satellite updates) renders at 30 fps; drags, tweens and crossfades render at
  // the display rate. Redrawing a nearly static globe at 120 Hz cost a desktop
  // CPU core for no visible difference.
  const coarsePointer = window.matchMedia ? window.matchMedia("(pointer: coarse)").matches : false;
  const steadyFrameMs = 1000 / 30;
  const activeFrameMs = coarsePointer ? 1000 / 40 : 0;
  // Static mode: nothing on the globe moves between satellite updates, so it
  // redraws with them, and at the steady rate only while the page scrolls or
  // something on the globe changes.
  const staticFrameMs = 250;
  let lastFrame = 0;
  const loop = () => {
    raf = 0;
    if (document.hidden || !globeOnscreen) return;
    const t = performance.now();
    const minFrameMs = globe.wantsFullFrameRate()
      ? activeFrameMs
      : staticMotion && !globeFramingDirty
        ? staticFrameMs
        : steadyFrameMs;
    if (minFrameMs && t - lastFrame < minFrameMs) {
      raf = requestAnimationFrame(loop);
      return;
    }
    const dtSeconds = lastFrame ? Math.min(0.1, (t - lastFrame) / 1000) : 1 / 60;
    lastFrame = t;
    const glLost = globe.isContextLost();
    if (!glLost) {
      if (globeFramingDirty) {
        globeFramingDirty = false;
        applyGlobeFraming();
      }
      // A zoom step or reset changes the clip without a scroll.
      clipGlobe(lastDockRect);
      globe.render(dtSeconds);
    }
    if (t - lastProp >= 250) {
      const now = new Date();
      updateClock(now);
      if (!glLost) {
        globe.setTime(now);
        if (terminatorOn) updateTerminator(now);
        void animateConstellation(now); // off-thread dots + trails
        refreshObserverLive();
      }
      lastProp = t;
    }
    raf = requestAnimationFrame(loop);
  };
  const start = () => {
    if (!raf && !document.hidden && globeOnscreen) raf = requestAnimationFrame(loop);
  };
  const stop = () => {
    if (!raf) return;
    cancelAnimationFrame(raf);
    raf = 0;
  };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stop();
      updateSkyLoopState();
      return;
    }
    lastProp = 0;
    markGlobeFramingDirty();
    updateSkyLoopState();
    start();
  });
  const globeIo = new IntersectionObserver(
    (entries) => {
      globeOnscreen = entries.some((e) => e.isIntersecting);
      if (globeOnscreen) {
        markGlobeFramingDirty();
        start();
      } else {
        stop();
      }
    },
    { threshold: 0.01 },
  );
  globeIo.observe($("globe-host"));
  start();
}

function updateClock(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  $("utc-clock").textContent = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

// ---- observer + skyplot + passes ------------------------------------------
// Paint the visible-satellite set: skyplot points + the obs-stats counts. Shared
// by the click burst (applyObserve) and the recurring live tick.
function renderVisible(vis: VisibleSat[]) {
  visible = vis;
  const aboveMask = vis.filter((v) => v.el >= maskDeg);

  const top = aboveMask[0]?.prn;
  const pts: SkyPoint[] = vis.map((v) => ({
    prn: v.prn,
    az: v.az,
    el: v.el,
    constellation: v.constellation,
    highlight: v.prn === top,
  }));
  skyPanel?.setPoints(pts);
  ovSky?.setPoints(pts);

  const byC: Record<string, number> = {};
  for (const v of aboveMask) byC[v.constellation] = (byC[v.constellation] || 0) + 1;
  $("obs-stats").innerHTML = [
    ["ABOVE HORIZON", `${vis.length}`],
    ["ABOVE MASK", `${aboveMask.length} (≥${maskDeg}°)`],
    ["GPS / GAL", `${byC.GPS || 0} / ${byC.GAL || 0}`],
    ["GLO / BDS", `${byC.GLO || 0} / ${byC.BDS || 0}`],
  ]
    .map(([k, v]) => `<span class="k">${k}</span><span class="v">${v}</span>`)
    .join("");
}

// Draw the worker's precomputed ground tracks on the globe WITHOUT re-propagating
// on the main thread: prime each track's ECEF array against its Sat's wasm Tle
// handle, then let globe.setGroundTracks build the lines (groundTrackEcefUnits
// returns the primed array, so no SGP4/frame work runs here).
// `fadeIn` is true only on the observer CLICK path (crossfade the new set in over
// the still-visible old set); the periodic live refresh leaves it false so tracks
// swap at full opacity with no fade — no steady-state blink.
function applyGroundTracks(tracks: ObserveTrack[], fadeIn = false) {
  const byPrn = new Map(sats.map((s) => [s.prn, s]));
  const subset: Sat[] = [];
  for (const t of tracks) {
    const s = byPrn.get(t.prn);
    if (!s) continue;
    primeGroundTrack(s.tle, t.ecef);
    subset.push(s);
  }
  globe.setGroundTracks(subset, new Date(), fadeIn); // center unused: every track is primed
}

// Apply the full worker result of a click: visible points, sky-pass arcs, globe
// ground tracks, and the upcoming-passes list.
function applyObserve(data: ObserveResult) {
  renderVisible(data.visible);

  skyArcs = data.arcs.map((a) => ({
    prn: a.prn,
    constellation: a.constellation,
    pts: a.az.map((az, i) => ({ az, el: a.el[i] })),
    nowIdx: a.nowIdx,
  }));
  skyPanel?.setArcs(skyArcs);
  ovSky?.setArcs(skyArcs);

  applyGroundTracks(data.groundTracks, true); // crossfade in — never contract the globe
  // The click already drew ground tracks; nudge the live-tick counter off 0 so the
  // next tick doesn't immediately rebuild them (they refresh again on the 8th tick).
  liveTickCount = 1;

  refreshSlant();
  if (overlayPanel === "sky") renderSkyOverlayTable();
}

// The 6 h pass list, delivered separately (a beat after the fast results) so the
// slow scan never delays tracks/skyplot. Fills the passes panel when it arrives.
function applyPasses(passes: ObservePass[]) {
  if (!passes.length) {
    $("pass-list").innerHTML = '<div class="muted">no rising passes in next 6h (continuous view)</div>';
    return;
  }
  $("pass-list").innerHTML = passes
    .map((p) => {
      const timing = passTimingLabel(p);
      return `<div class="pass-row"><span class="prn" style="color:${CONSTELLATION[p.constellation].css}">${p.prn}</span><span class="t">${timing}</span><span class="el">${p.maxEl.toFixed(0)}°</span></div>`;
    })
    .join("");
}

// Recurring live tick (driven by the render loop). Refresh the visible set every
// call and the globe ground tracks every 8th tick, all off-thread. An in-flight
// guard drops overlapping ticks so a slow burst never queues up behind itself.
let liveBusy = false;
let observerBurstBusy = false;
function refreshObserverLive() {
  if (!observer || liveBusy || observerBurstBusy) return;
  const { lat, lon } = observer;
  liveBusy = true;
  const includeTracks = liveTickCount % 8 === 0;
  observeApi
    .live(lat, lon, nowMicros(new Date()), includeTracks)
    .then((data) => {
      if (!observer || observer.lat !== lat || observer.lon !== lon) return;
      renderVisible(data.visible);
      if (data.groundTracks) applyGroundTracks(data.groundTracks);
      liveTickCount++;
      refreshSlant();
      if (overlayPanel === "sky") renderSkyOverlayTable();
    })
    .catch((e) => showError("observer refresh failed", e))
    .finally(() => {
      liveBusy = false;
    });
}

// ---- offline reverse geocode: which country contains the clicked point --------
// Point-in-polygon against bundled Natural Earth 110m countries (name + geometry,
// ~170 KB). Fully client-side: no key, no runtime network, no per-request cost.
// Returns the country name, or "open ocean" when the click misses all land.
// deno-lint-ignore no-explicit-any
let countries: any = null;
// deno-lint-ignore no-explicit-any
let states: any = null;
function pointInRing(ring: number[][], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function ringsContain(rings: number[][][], x: number, y: number): boolean {
  if (!rings.length || !pointInRing(rings[0], x, y)) return false;
  for (let i = 1; i < rings.length; i++) if (pointInRing(rings[i], x, y)) return false; // hole
  return true;
}
// deno-lint-ignore no-explicit-any
function featureAt(fc: any, x: number, y: number): any {
  if (!fc) return null;
  for (const f of fc.features) {
    const g = f.geometry;
    if (g.type === "Polygon" && ringsContain(g.coordinates, x, y)) return f;
    if (g.type === "MultiPolygon" && g.coordinates.some((p: number[][][]) => ringsContain(p, x, y))) return f;
  }
  return null;
}
function geocode(lat: number, lon: number): string {
  // State/province first (covers US states + major countries), then country, then ocean.
  const st = featureAt(states, lon, lat);
  if (st) return `${st.properties.name}, ${st.properties.admin}`;
  const co = featureAt(countries, lon, lat);
  if (co) return co.properties.name;
  return countries || states ? "open ocean" : "";
}

// Dedup token: only the newest observer click's worker result is applied, so a
// rapid series of clicks never paints a stale (superseded) burst.
let observeSeq = 0;
let passSeq = 0;
let passBusy = false;

async function scanPassesForObserver(seq: number, lat: number, lon: number, micros: bigint, perfKey: string): Promise<void> {
  const thisPassSeq = ++passSeq;
  if (passBusy) resetPassWorker();
  passBusy = true;
  const api = passWorker.api;
  try {
    await ensurePassWorkerReady();
    const passes = await api.passes(lat, lon, micros);
    if (thisPassSeq !== passSeq || seq !== observeSeq) return;
    if (!observer || observer.lat !== lat || observer.lon !== lon) return;
    applyPasses(passes);
    performance.mark(`${perfKey}:passes`);
    performance.measure("sidereon:observer:passes", `${perfKey}:start`, `${perfKey}:passes`);
  } catch (e) {
    if (thisPassSeq !== passSeq || seq !== observeSeq) return;
    showError("pass scan failed", e);
  } finally {
    if (thisPassSeq === passSeq) passBusy = false;
  }
}

function setObserver(lat: number, lon: number, recenter = false) {
  observer = { lat, lon };

  // Cheap, synchronous UI updates land immediately — no SGP4 here, so the click
  // never blocks paint: the observer marker, the coords, and the (fast, offline)
  // reverse geocode.
  globe.setObserver(lat, lon);
  // On a real click, smoothly bring the picked point to face the viewer (the
  // default load observer passes recenter=false, so the hero keeps idle-spinning).
  if (recenter) globe.faceObserver(lat, lon);
  // Leave the previous observer's tracks fully visible until the worker's new set
  // is ready (setGroundTracks crossfades them in) — the globe never contracts to
  // empty during the async compute. The observer ring pulses meanwhile.
  globe.setObserverPending(true);
  const hemiLat = lat >= 0 ? "N" : "S";
  const hemiLon = lon >= 0 ? "E" : "W";
  const place = geocode(lat, lon);
  const coords = `${Math.abs(lat).toFixed(3)}° ${hemiLat} &nbsp; ${Math.abs(lon).toFixed(3)}° ${hemiLon}${place ? ` <span class="obs-place">· ${place}</span>` : ""}`;
  $("obs-coords").innerHTML = coords;
  // mirror onto the paired globe stage so clicking the globe shows where, right
  // beside the skyplot it drives, and onto the hero, under the ABMF solve.
  for (const id of ["live-obs-coords", "hero-observer-coords"]) {
    const el = document.getElementById(id);
    if (el) el.innerHTML = coords;
  }
  markGlobeFramingDirty();

  liveTickCount = 0;
  $("pass-list").innerHTML = '<div class="muted">scanning passes…</div>';

  // The heavy work — visible satellites, sky-pass arcs, globe ground tracks, and
  // the 6 h pass scan — runs in the worker. The page stays responsive while it
  // computes; the arrays are rendered when they arrive.
  const seq = ++observeSeq;
  const perfKey = `sidereon:observer:${seq}`;
  performance.mark(`${perfKey}:start`);
  if (observerBurstBusy) resetClickWorker();
  observerBurstBusy = true;
  const micros = nowMicros(new Date());
  const api = clickWorker.api;
  ensureClickWorkerReady()
    .then(() => api.observe(lat, lon, micros))
    .then((data) => {
      if (seq !== observeSeq) return; // a newer click superseded this one
      if (!observer || observer.lat !== lat || observer.lon !== lon) return;
      applyObserve(data);
      performance.mark(`${perfKey}:fast`);
      performance.measure("sidereon:observer:fast", `${perfKey}:start`, `${perfKey}:fast`);
      globe.setObserverPending(false); // fast result in — stop the pulse
    })
    .catch((e) => {
      if (seq !== observeSeq) return;
      globe.setObserverPending(false);
      showError("observer update failed", e);
    })
    .finally(() => {
      if (seq === observeSeq) observerBurstBusy = false;
    });
  void scanPassesForObserver(seq, lat, lon, micros, perfKey);
}

// ---- SPP solve -------------------------------------------------------------
// The panel compares RAW with the selected correction set, both at the selected
// elevation mask. All four configurations at a mask are solved together (one
// shared coarse seed) the first time that mask is used, then served from the
// cache: the correction buttons never solve, and the slider solves only when it
// is released at a mask not seen before.
function runSolve() {
  if (!sppData) return;
  const data = sppData;
  const mask = maskDeg;
  requestAnimationFrame(() => {
    try {
      const configResults = solveCache.get(data, mask, () => solveSppConfigs(data, mask));
      const dual = compareSolves(configResults.none, configResults[solveCorrKey]);
      lastDual = dual;
      lastSolveConfigResults = configResults;
      renderSolve(dual);
      // Refresh only the overlay's results (not its relocated controls), so a
      // re-solve triggered by the overlay's mask slider never rebuilds and
      // interrupts that very slider.
      if (overlayPanel === "solve") refreshSolveOverlay();
    } catch (e) {
      showError("SPP solve failed", e);
      $("solve-headline").innerHTML = '<span class="err">solve failed: see console</span>';
    }
  });
}

function renderSolve(dual: DualSolve) {
  const r = dual.raw; // RAW baseline: broadcast geometry + clock only
  const c = dual.corrected; // ACTIVE: panel correction set
  const p = sppData!.provenance;
  const g = c.geodetic; // the active fix is what the controls produced
  const cfg = activeLabelFor(c);

  $("solve-headline").innerHTML =
    `<span class="big">${c.usedSats.length} SATELLITES <span class="arrow">→</span> ${fmtLen(c.distanceFromHeaderM)} 3D FROM RINEX HEADER POSITION</span>` +
    `<span class="sub">${cfg} · SOLVE ${computeLabel(c)}, MEASURED WHEN FIRST SOLVED · ${netNote()}</span>`;

  const hemiLat = g.latDeg >= 0 ? "N" : "S";
  const hemiLon = g.lonDeg >= 0 ? "E" : "W";
  $("solve-llh").innerHTML = [
    ["LAT", `${Math.abs(g.latDeg).toFixed(6)}° ${hemiLat}`],
    ["LON", `${Math.abs(g.lonDeg).toFixed(6)}° ${hemiLon}`],
    ["HEIGHT", `${g.heightM.toFixed(2)} m`],
  ]
    .map(([k, v]) => `<div class="llh-cell"><span class="k">${k}</span><span class="v">${v}</span></div>`)
    .join("");

  const used = $("solve-used");
  if (used) used.textContent = `satellites used: ${c.usedSats.length} of ${p.obsCount} observed${unresolvedNote()}`;

  const compRows: [string, string, string][] = [
    ["3D FROM RINEX HEADER POS", fmtLen(r.distanceFromHeaderM), fmtLen(c.distanceFromHeaderM)],
    ["SATS USED", `${r.usedSats.length}`, `${c.usedSats.length}`],
    ["HEIGHT", `${r.geodetic.heightM.toFixed(2)} m`, `${c.geodetic.heightM.toFixed(2)} m`],
    ["RESID RMS", fmtLen(r.residualRmsM), fmtLen(c.residualRmsM)],
    ["COMPUTE", computeCell(r, 2), computeCell(c, 2)],
  ];
  $("solve-compare").innerHTML =
    `<div class="cmp-row cmp-head"><span class="k"></span><span class="v">${activeLabelFor(r)}</span><span class="v amber">${cfg}</span></div>` +
    compRows
      .map(
        ([k, a, b]) =>
          `<div class="cmp-row"><span class="k">${k}</span><span class="v">${a}</span><span class="v">${b}</span></div>`,
      )
      .join("");

  $("compare-note").innerHTML = shiftNote(dual);

  updateSolveScatter();
  updateHeroReadout(dual.corrected);
  updateNetPill();
}

function tuple3(values: ArrayLike<number>): [number, number, number] {
  return [values[0], values[1], values[2]];
}

function solveScatterColor(key: SolveScatterKey): string {
  if (key === "none") return "#ff6b6b";
  if (key === "iono") return "#c8f7ff";
  if (key === "tropo") return "#ffb347";
  return "#35e0d8";
}

function updateSolveScatter(): void {
  if (!sppData || !lastSolveConfigResults) return;
  const targets = buildSolveScatterPoints(
    CORR_KEYS.map((key) => ({
      key,
      label: corrLabelFor(lastSolveConfigResults![key].corrections),
      positionM: tuple3(lastSolveConfigResults![key].positionM),
    })),
    solveCorrKey,
    sppData.provenance.headerPositionM,
    sppData.provenance.stationLatDeg,
    sppData.provenance.stationLonDeg,
  );
  solveScatterTransition = beginSolveScatterTransition(
    solveScatterPoints,
    targets,
    performance.now(),
  );
  drawSolveScatterFrame();
}

function drawSolveScatterFrame(): void {
  if (solveScatterRaf) cancelAnimationFrame(solveScatterRaf);
  const tick = () => {
    if (!solveScatterTransition) return;
    const now = performance.now();
    solveScatterPoints = interpolateSolveScatterTransition(solveScatterTransition, now);
    const canvas = document.getElementById("solve-scatter") as HTMLCanvasElement | null;
    if (canvas) drawSolveScatterCanvas(canvas, solveScatterPoints);
    const ovCanvas = document.getElementById("ov-solve-scatter") as HTMLCanvasElement | null;
    if (ovCanvas) drawSolveScatterCanvas(ovCanvas, solveScatterPoints);
    if (now - solveScatterTransition.startedAtMs < solveScatterTransition.durationMs) {
      solveScatterRaf = requestAnimationFrame(tick);
    } else {
      solveScatterRaf = 0;
    }
  };
  solveScatterRaf = requestAnimationFrame(tick);
}

function drawSolveScatterCanvas(canvas: HTMLCanvasElement, points: SolveScatterPoint[]): void {
  const rect = canvas.getBoundingClientRect();
  if (Math.min(rect.width, rect.height) <= 60) return;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);
  ctx.fillStyle = "rgba(5, 7, 13, 0.92)";
  ctx.fillRect(0, 0, rect.width, rect.height);

  const cx = rect.width * 0.5;
  const cy = rect.height * 0.5;
  const pad = 30;
  const outer = Math.min(rect.width, rect.height) * 0.5 - pad;

  // Log-radial target plot. The whole story of this panel is a ~25 m raw error
  // collapsing to ~3 m, which on a linear scale piles every interesting dot
  // onto the center. Radius maps log10 of the horizontal error between a
  // 0.3 m floor and the outermost ring, so raw and corrected fixes separate
  // cleanly; bearing from the header position stays true. Values live in the legend, never
  // on the canvas, so nothing can collide.
  const maxError = Math.max(...points.map((point) => point.errorM), 1);
  const rings = [1, 3, 10, 30, 100].filter(
    (ring, index, all) => ring >= 1 && (index === 0 || all[index - 1] < maxError * 1.05),
  );
  const floorM = 0.3;
  const topM = rings[rings.length - 1];
  const radiusFor = (errorM: number) =>
    outer *
    (Math.log10(Math.max(errorM, floorM) / floorM) / Math.log10(topM / floorM));

  ctx.font = "11px IBM Plex Mono, monospace";
  ctx.lineWidth = 1;
  for (const ring of rings) {
    const r = radiusFor(ring);
    ctx.strokeStyle = "rgba(53, 224, 216, 0.09)";
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#7d9aa0";
    ctx.fillText(`${ring} m`, cx + 4, cy - r + 11);
  }
  ctx.strokeStyle = "rgba(53, 224, 216, 0.36)";
  ctx.beginPath();
  ctx.moveTo(cx - 11, cy);
  ctx.lineTo(cx + 11, cy);
  ctx.moveTo(cx, cy - 11);
  ctx.lineTo(cx, cy + 11);
  ctx.stroke();

  ctx.fillStyle = "#7d9aa0";
  ctx.fillText("HEADER POSITION AT CENTER · LOG RADIAL", 10, 17);
  ctx.fillText("E", rect.width - 18, cy - 6);
  ctx.fillText("N", cx + 6, 14);

  for (const point of points) {
    const horiz = Math.hypot(point.eastM, point.northM);
    const r = radiusFor(Math.max(point.errorM, horiz > 0 ? horiz : point.errorM));
    const angle = horiz > 0 ? Math.atan2(point.northM, point.eastM) : Math.PI / 2;
    const x = cx + Math.cos(angle) * r;
    const y = cy - Math.sin(angle) * r;
    ctx.strokeStyle = "rgba(207, 233, 236, 0.14)";
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(x, y);
    ctx.stroke();
    ctx.fillStyle = solveScatterColor(point.key);
    ctx.shadowColor = solveScatterColor(point.key);
    ctx.shadowBlur = point.active ? 14 : 6;
    ctx.beginPath();
    ctx.arc(x, y, point.active ? 5.5 : 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
  }
  updateSolveScatterKeys(points);
}

// The legend rows carry the live numbers so the canvas never draws colliding
// text: "RAW 25.43 m" reads better in a row than stacked over the dots.
function updateSolveScatterKeys(points: SolveScatterPoint[]): void {
  const keyForMarker: Record<string, SolveScatterPoint["key"]> = {
    raw: "none",
    iono: "iono",
    tropo: "tropo",
    both: "both",
  };
  for (const keyBox of document.querySelectorAll<HTMLElement>(".solve-scatter-key")) {
    for (const span of keyBox.querySelectorAll<HTMLElement>("span")) {
      const marker = span.querySelector("i");
      if (!marker) continue;
      const pointKey = keyForMarker[marker.className];
      const point = points.find((p) => p.key === pointKey);
      if (!point) continue;
      const text = ` ${marker.className.toUpperCase()} ${fmtLen(point.errorM)}`;
      if (span.dataset.keyText !== text) {
        span.dataset.keyText = text;
        span.replaceChildren(marker, document.createTextNode(text));
      }
      span.classList.toggle("active", point.active);
    }
  }
}

// Each pill follows its exhibit: LOADING until its inputs arrive, then
// COMPUTED IN THIS TAB, or the count of unexpected requests if any were made.
const PILL_EXHIBIT: Record<string, Exhibit> = {
  "hero-net-pill": "solve",
  "net-pill": "solve",
  "live-net-pill": "constellation",
  "coverage-net-pill": "constellation",
  "conj-net-pill": "constellation",
  "iod-net-pill": "constellation",
  "track-net-pill": "track",
  "rtk-net-pill": "rtk",
};
function updateNetPill() {
  const n = unexpectedFetches.length;
  for (const [id, exhibit] of Object.entries(PILL_EXHIBIT)) {
    const pill = document.getElementById(id);
    if (!pill) continue;
    const state = exhibitState.get(exhibit);
    const text = pillText(state, n);
    if (pill.textContent !== text) pill.textContent = text;
    pill.title = n ? `Unexpected requests: ${unexpectedFetches.join(", ")}` : "Data files are fetched once; every computation runs in this tab";
    pill.classList.toggle("warn", n !== 0 || state === "failed");
  }
}

// ---- hero readout ----------------------------------------------------------
// The right-hand stage shows the SOLVE panel's selected result: a real SPP fix
// of one recorded multi-GNSS epoch from IGS station ABMF (Guadeloupe), computed
// in this tab, with its configuration, mask, compute time, satellites used and
// the 3D distance from the RINEX header position. It changes only when the
// panel's selection does; nothing solves on a timer.
// Prepend each constellation name with a dot in the same hue used to render its
// orbits on the globe, sourced from the shared colors.ts palette.
function constellationsWithDots(list: string): string {
  const colorByName: Record<string, string> = {
    GPS: CONSTELLATION.GPS.css,
    GLONASS: CONSTELLATION.GLO.css,
    Galileo: CONSTELLATION.GAL.css,
    BeiDou: CONSTELLATION.BDS.css,
    QZSS: "#b39ddb",
  };
  return list
    .split(" \u00b7 ")
    .map((name) => {
      const c = colorByName[name.trim()];
      const dot = c ? `<span class="con-dot" style="background:${c};box-shadow:0 0 5px ${c}"></span>` : "";
      return `${dot}${name}`;
    })
    .join(" \u00b7 ");
}

// The hero solve's station on the globe: ABMF, placed from the first fix.
let stationLL: { lat: number; lon: number } | null = null;
function placeStation(): void {
  if (stationLL && globe) globe.setStation(stationLL.lat, stationLL.lon);
}

function updateHeroReadout(fix: SppResult) {
  const el = document.getElementById("hero-readout");
  if (!el) return;
  if (!stationLL) {
    stationLL = { lat: fix.geodetic.latDeg, lon: fix.geodetic.lonDeg };
    placeStation();
  }
  const g = fix.geodetic;
  const hemiLat = g.latDeg >= 0 ? "N" : "S";
  const hemiLon = g.lonDeg >= 0 ? "E" : "W";
  const ms = fix.computeMs.toFixed(1);
  el.innerHTML =
    `<div class="hr-label"><i class="mark-station" aria-hidden="true"></i>STATION ABMF, GUADELOUPE · SPP SOLVE IN THIS TAB OF A RECORDED IGS EPOCH · ${activeLabelFor(fix)}</div>` +
    `<div class="hr-pos">` +
    `<span class="hr-coord">${Math.abs(g.latDeg).toFixed(6)}° ${hemiLat}</span>` +
    `<span class="hr-coord">${Math.abs(g.lonDeg).toFixed(6)}° ${hemiLon}</span>` +
    `</div>` +
    `<div class="hr-truth">3D distance from RINEX header position · <b>${fmtLen(fix.distanceFromHeaderM)}</b></div>` +
    `<div class="hr-stats">` +
    `<span title="${computeLabel(fix, 2)}, measured when first solved"><i>compute</i><b>${ms} ms</b></span>` +
    `<span><i>servers</i><b>0</b></span>` +
    `<span><i>sats used</i><b>${fix.usedCount}</b></span>` +
    `<span><i>pseudoranges</i><b>${fix.obsCount}</b></span>` +
    `</div>` +
    `<div class="hr-sats">solving real recorded ${constellationsWithDots(sppData?.provenance.constellations ?? "")} pseudoranges</div>`;
}

// ---- TRACK CLEANUP: real phone drive + WASM TrackFilter --------------------
type Vec3 = [number, number, number];
type CovLower = [number, number, number, number, number, number];
interface TrackSample {
  t: number;
  r: Vec3; // raw local ENU metres
  q: Vec3; // SPAN truth local ENU metres
  c: CovLower; // solver covariance, local ENU lower triangle
  u: number;
  e: number;
}
interface TrackDataset {
  schema: number;
  meta: {
    dataset: string;
    drive: string;
    phone: string;
    license: string;
    referenceRun?: {
      rawRmsM: number;
      rawMaxM: number;
      filteredRmsM: number;
      filteredMaxM: number;
      smoothedRmsM: number;
      smoothedMaxM: number;
    };
  };
  origin: { frame: string; latDeg: number; lonDeg: number; heightM: number };
  samples: TrackSample[];
}

let trackData: TrackDataset | null = null;
let trackState: TrackReplayState = createTrackReplayState(0);
let trackFilter: TrackFilter | null = null;
let trackHistory: TrackRtsHistoryBuilder | null = null;
let trackFiltered: Vec3[] = [];
let trackSpikeIndices: number[] = [];
let trackSpikeRun: { maxIdx: number; maxDev: number; lastIdx: number } | null = null;
let trackSmoothed: Vec3[] | null = null;
let trackRaf = 0;
let trackLastFrame = 0;
let trackLastPaint = 0;
let trackPanelVisible = false;

let rtkState: RtkPanelState = createRtkPanelState();
let rtkResult: RtkDemoResult | null = null;
let rtkConvergence: RtkConvergencePoint[] = [];
let rtkPlotRaf = 0;
let rtkPlotStart = 0;

// Static asset generated from GSDC 2020-05-14-US-MTV-1, Pixel4_GnssLog.20o,
// and SPAN_Pixel4_10Hz.nmea. Dataset license: CC BY 4.0.
async function loadTrackCleanupData(): Promise<void> {
  const buf = await (await okFetch("/data/track-cleanup-gsdc-mtv.json")).arrayBuffer();
  const text = new TextDecoder().decode(buf);
  const data = JSON.parse(text) as TrackDataset;
  if (data.schema !== 1 || !Array.isArray(data.samples) || data.samples.length < 2) {
    throw new Error("invalid track cleanup asset");
  }
  trackData = data;
  resetTrackRuntime(false);
}

function covFromLower(c: CovLower): number[][] {
  return [
    [c[0], c[1], c[2]],
    [c[1], c[3], c[4]],
    [c[2], c[4], c[5]],
  ];
}

function copyVec3(values: number[]): Vec3 {
  return [values[0], values[1], values[2]];
}

function resetTrackRuntime(playing: boolean): void {
  if (!trackData) return;
  trackFilter?.free?.();
  trackHistory?.free?.();
  const first = trackData.samples[0];
  trackFilter = TrackFilter.fromPosition({
    frame: "enu",
    initialTS: first.t,
    initialPositionM: first.r,
    positionCovarianceM2: covFromLower(first.c),
    initialVelocityVarianceM2S2: 1.0,
    accelerationVarianceSpectralDensityM2S3: 0.2,
  });
  trackHistory = TrackRtsHistoryBuilder.fromFilter(trackFilter);
  trackFiltered = [first.r];
  trackSpikeIndices = [];
  trackSpikeRun = null;
  trackSmoothed = null;
  trackState = setTrackReplayPlaying(createTrackReplayState(trackData.samples.length, trackState.speed || 24), playing);
  trackLastFrame = 0;
  trackLastPaint = 0;
  renderTrackPanel();
}

function ensureTrackFilteredThrough(cursor: number): void {
  if (!trackData || !trackFilter || !trackHistory) return;
  const n = Math.min(cursor, trackData.samples.length);
  while (trackFiltered.length < n) {
    const sample = trackData.samples[trackFiltered.length];
    const dt = Math.max(0, sample.t - (trackFilter.state as { tS: number }).tS);
    trackFilter.predictRecorded(dt, trackHistory);
    const update = trackFilter.updatePositionRecorded(
      { positionM: sample.r, covarianceM2: covFromLower(sample.c) },
      trackHistory,
    ) as { updated: { positionM: number[] } };
    const filtered = copyVec3(update.updated.positionM);
    const deviation = Math.hypot(sample.r[0] - filtered[0], sample.r[1] - filtered[1]);
    const idx = trackFiltered.length;
    // One mark per spike EVENT: a run of consecutive divergent epochs collapses
    // to its worst point, so clusters read as single rejections, not noise.
    if (deviation > 8) {
      if (trackSpikeRun && idx - trackSpikeRun.lastIdx <= 4) {
        trackSpikeRun.lastIdx = idx;
        if (deviation > trackSpikeRun.maxDev) {
          trackSpikeRun.maxDev = deviation;
          trackSpikeRun.maxIdx = idx;
        }
      } else {
        if (trackSpikeRun) trackSpikeIndices.push(trackSpikeRun.maxIdx);
        trackSpikeRun = { maxIdx: idx, maxDev: deviation, lastIdx: idx };
      }
    } else if (trackSpikeRun && idx - trackSpikeRun.lastIdx > 4) {
      trackSpikeIndices.push(trackSpikeRun.maxIdx);
      trackSpikeRun = null;
    }
    trackFiltered.push(filtered);
  }
}

function runTrackSmoother(): void {
  if (!trackData || !trackHistory || trackSmoothed) return;
  ensureTrackFilteredThrough(trackData.samples.length);
  const history = trackHistory.finish();
  const smoothed = smoothTrackRts(history);
  trackSmoothed = (smoothed.epochs as { state: { positionM: number[] } }[]).map((epoch) =>
    copyVec3(epoch.state.positionM),
  );
  trackState = markTrackReplaySmoothed(trackState);
  history.free?.();
  smoothed.free?.();
  trackHistory.free?.();
  trackHistory = null;
  renderTrackPanel();
}

function trackError(points: Vec3[], count: number): { rmsM: number; maxM: number } | null {
  if (!trackData || count <= 0) return null;
  const n = Math.min(count, points.length, trackData.samples.length);
  if (n <= 0) return null;
  let sum = 0;
  let max = 0;
  for (let i = 0; i < n; i++) {
    const truth = trackData.samples[i].q;
    const p = points[i];
    const err = Math.hypot(p[0] - truth[0], p[1] - truth[1], p[2] - truth[2]);
    sum += err * err;
    if (err > max) max = err;
  }
  return { rmsM: Math.sqrt(sum / n), maxM: max };
}

function fmtTrackMetric(v: number | undefined): string {
  return v === undefined || !Number.isFinite(v) ? "·" : `${v.toFixed(2)} m`;
}

function trackBounds(): { minX: number; maxX: number; minY: number; maxY: number } | null {
  if (!trackData) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const s of trackData.samples) {
    for (const p of [s.r, s.q]) {
      minX = Math.min(minX, p[0]);
      maxX = Math.max(maxX, p[0]);
      minY = Math.min(minY, p[1]);
      maxY = Math.max(maxY, p[1]);
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, maxX, minY, maxY };
}

function drawTrackLine(
  ctx: CanvasRenderingContext2D,
  points: Vec3[],
  count: number,
  project: (p: Vec3) => [number, number],
  color: string,
  width: number,
  alpha: number,
): void {
  const n = Math.min(count, points.length);
  if (n < 2) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const [x, y] = project(points[i]);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.restore();
}

function drawTrackCanvas(): void {
  if (!trackData) return;
  const canvas = document.getElementById("track-canvas") as HTMLCanvasElement | null;
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);
  ctx.fillStyle = "rgba(5, 7, 13, 0.9)";
  ctx.fillRect(0, 0, rect.width, rect.height);

  const b = trackBounds();
  if (!b) return;
  const pad = 18;
  const spanX = Math.max(1, b.maxX - b.minX);
  const spanY = Math.max(1, b.maxY - b.minY);
  const scale = Math.min((rect.width - pad * 2) / spanX, (rect.height - pad * 2) / spanY);
  const x0 = (rect.width - spanX * scale) / 2;
  const y0 = (rect.height - spanY * scale) / 2;
  const project = (p: Vec3): [number, number] => [x0 + (p[0] - b.minX) * scale, rect.height - (y0 + (p[1] - b.minY) * scale)];

  ctx.strokeStyle = "rgba(53, 224, 216, 0.07)";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 6; i++) {
    const x = pad + ((rect.width - pad * 2) * i) / 6;
    const y = pad + ((rect.height - pad * 2) * i) / 6;
    ctx.beginPath();
    ctx.moveTo(x, pad);
    ctx.lineTo(x, rect.height - pad);
    ctx.moveTo(pad, y);
    ctx.lineTo(rect.width - pad, y);
    ctx.stroke();
  }

  const raw = trackData.samples.map((s) => s.r);
  const truth = trackData.samples.map((s) => s.q);
  const count = trackState.cursor;
  drawTrackLine(ctx, truth, trackData.samples.length, project, "#5c7a80", 1, 0.32);
  drawTrackLine(ctx, raw, count, project, "#ff5d73", 1.2, 0.6);
  drawTrackLine(ctx, trackFiltered, count, project, "#35e0d8", 1.8, 0.92);
  if (trackSmoothed) drawTrackLine(ctx, trackSmoothed, trackSmoothed.length, project, "#ffb347", 2.0, 0.92);

  // Spike markers: where the raw fix diverged hard from the filtered track,
  // leave a fading rose cross so the rejections stay visible after the head
  // moves on. This is the panel's whole argument made watchable.
  for (const idx of trackSpikeIndices) {
    if (idx >= count) break;
    const age = count - idx;
    const alpha = Math.max(0.12, 1 - age / 600) * 0.9;
    const [sx, sy] = project(raw[idx]);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = "#ff5d73";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(sx - 4, sy - 4);
    ctx.lineTo(sx + 4, sy + 4);
    ctx.moveTo(sx - 4, sy + 4);
    ctx.lineTo(sx + 4, sy - 4);
    ctx.stroke();
    if (age < 40) {
      ctx.globalAlpha = (1 - age / 40) * 0.5;
      ctx.beginPath();
      ctx.arc(sx, sy, 4 + age * 0.5, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  const head = trackFiltered[Math.min(count - 1, trackFiltered.length - 1)];
  if (head) {
    const [x, y] = project(head);
    ctx.fillStyle = "#35e0d8";
    ctx.shadowColor = "#35e0d8";
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.arc(x, y, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
  }
}

function renderTrackStats(): void {
  if (!trackData) return;
  const raw = trackData.samples.map((s) => s.r);
  const rawErr = trackError(raw, trackState.cursor);
  const filteredErr = trackError(trackFiltered, trackState.cursor);
  const smoothedErr = trackSmoothed ? trackError(trackSmoothed, trackSmoothed.length) : null;
  const rows: [string, { rmsM: number; maxM: number } | null][] = [
    ["RAW", rawErr],
    ["FILTERED", filteredErr],
    ["SMOOTHED", smoothedErr],
  ];
  $("track-errors").innerHTML =
    `<div class="cmp-row cmp-head"><span class="k"></span><span class="v">RMS</span><span class="v amber">MAX</span></div>` +
    rows
      .map(
        ([k, m]) =>
          `<div class="cmp-row"><span class="k">${k}</span><span class="v">${fmtTrackMetric(m?.rmsM)}</span><span class="v">${fmtTrackMetric(m?.maxM)}</span></div>`,
      )
      .join("");

  const idx = Math.max(0, Math.min(trackState.cursor - 1, trackData.samples.length - 1));
  const sample = trackData.samples[idx];
  $("track-progress").textContent =
    `${trackState.cursor}/${trackData.samples.length} epochs · t+${sample.t.toFixed(0)}s · ` +
    `${sample.u} sats · residual ${sample.e.toFixed(1)} m`;
  $("track-status").textContent = trackSmoothed
    ? "RTS SMOOTHER COMPLETE"
    : trackState.complete
      ? "RUNNING RTS SMOOTHER"
      : trackState.playing
        ? "REPLAYING"
        : "PAUSED";
}

function renderTrackPanel(): void {
  const play = document.getElementById("track-play") as HTMLButtonElement | null;
  const speed = document.getElementById("track-speed") as HTMLInputElement | null;
  const speedVal = document.getElementById("track-speed-val");
  if (!trackData) {
    const progress = document.getElementById("track-progress");
    if (progress) progress.textContent = exhibitAwaiting("track", "loading track…");
    return;
  }
  if (play) play.textContent = trackState.playing ? "PAUSE" : trackState.complete ? "REPLAY" : "PLAY";
  if (speed) speed.value = String(trackState.speed);
  if (speedVal) speedVal.textContent = `${trackState.speed}x`;
  renderTrackStats();
  drawTrackCanvas();
  updateNetPill();
}

function startTrackLoop(): void {
  if (trackRaf || !trackState.playing || !trackPanelVisible || document.hidden) return;
  trackRaf = requestAnimationFrame(trackLoop);
}

function stopTrackLoop(): void {
  if (!trackRaf) return;
  cancelAnimationFrame(trackRaf);
  trackRaf = 0;
}

function trackLoop(now: number): void {
  trackRaf = 0;
  if (!trackState.playing || !trackPanelVisible || document.hidden) return;
  if (!trackLastFrame) {
    trackLastFrame = now;
    trackLastPaint = now;
    trackRaf = requestAnimationFrame(trackLoop);
    return;
  }
  if (now - trackLastPaint < 1000 / 30) {
    trackRaf = requestAnimationFrame(trackLoop);
    return;
  }
  const next = advanceTrackReplay(trackState, now - trackLastFrame);
  trackLastFrame = now;
  trackLastPaint = now;
  trackState = next;
  ensureTrackFilteredThrough(trackState.cursor);
  renderTrackPanel();
  if (trackState.complete && !trackSmoothed) runTrackSmoother();
  startTrackLoop();
}

function toggleTrackReplay(): void {
  if (!trackData) return;
  if (trackState.complete && !trackState.playing) {
    resetTrackRuntime(true);
    startTrackLoop();
    return;
  }
  trackState = setTrackReplayPlaying(trackState, !trackState.playing);
  renderTrackPanel();
  if (trackState.playing) startTrackLoop();
  else stopTrackLoop();
}

// ---- RTK IN THE BROWSER ----------------------------------------------------
function rtkPhaseLabel(): string {
  if (rtkState.phase === "complete" && rtkResult?.fixedStatus === "Fixed") return "FIXED";
  if (rtkState.phase === "error") return "ERROR";
  return rtkState.phase.toUpperCase();
}

function fmtSigned(m: number, digits = 6): string {
  return `${m >= 0 ? "+" : ""}${m.toFixed(digits)}`;
}

function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "waiting";
  return `${ms.toFixed(1)} ms`;
}

function fmtRatio(v: number | undefined): string {
  return v === undefined ? "waiting" : v.toFixed(2);
}

function renderRtkPanel(): void {
  const run = document.getElementById("rtk-run") as HTMLButtonElement | null;
  const status = document.getElementById("rtk-status");
  const baseline = document.getElementById("rtk-baseline");
  const error = document.getElementById("rtk-error");
  const ratio = document.getElementById("rtk-ratio");
  const wall = document.getElementById("rtk-wall");
  const table = document.getElementById("rtk-errors");
  const foot = document.getElementById("rtk-foot");
  if (run) run.disabled = rtkState.running || !rtkAssets;
  if (status) {
    status.textContent = rtkPhaseLabel();
    status.classList.toggle("fixed", rtkState.phase === "complete" && rtkResult?.fixedStatus === "Fixed");
    status.classList.toggle("busy", rtkState.running);
    status.classList.toggle("error", rtkState.phase === "error");
  }
  if (!rtkResult) {
    if (baseline) baseline.textContent = exhibitAwaiting("rtk", rtkState.error ?? "waiting");
    if (error) error.textContent = "waiting";
    if (ratio) ratio.textContent = "waiting";
    if (wall) wall.textContent = fmtMs(rtkState.wallMs);
    if (table) table.innerHTML = '<div class="muted">run the RTK solve</div>';
    drawRtkCanvas(0);
    updateNetPill();
    return;
  }

  const b = rtkResult.fixedBaselineM;
  if (baseline) baseline.textContent = `X ${fmtSigned(b[0])} · Y ${fmtSigned(b[1])} · Z ${fmtSigned(b[2])} m`;
  if (error) error.textContent = `${fmtLen(rtkResult.fixedErrorM)} fixed · ${fmtLen(rtkResult.floatErrorM)} float`;
  if (ratio) ratio.textContent = `${fmtRatio(rtkResult.fixedRatio)} · WL ${rtkResult.wideLaneCount}`;
  if (wall) wall.textContent = fmtMs(rtkResult.wallMs);
  if (table) {
    const rows: [string, string, string][] = [
      ["EPOCHS", `${rtkResult.epochs} obs`, `${rtkResult.sp3Epochs} sp3`],
      ["BASELINE LENGTH", fmtLen(rtkResult.truthLengthM), "ITRF truth"],
      ["FLOAT ERROR", fmtLen(rtkResult.floatErrorM), fmtMs(rtkResult.floatMs)],
      ["FIXED ERROR", fmtLen(rtkResult.fixedErrorM), fmtMs(rtkResult.fixedMs)],
      ["ARC BUILD", fmtMs(rtkResult.buildMs), `${rtkConvergence.length} states`],
    ];
    table.innerHTML =
      `<div class="cmp-row cmp-head"><span class="k"></span><span class="v">VALUE</span><span class="v amber">DETAIL</span></div>` +
      rows
        .map(
          ([k, a, c]) =>
            `<div class="cmp-row"><span class="k">${k}</span><span class="v">${a}</span><span class="v">${c}</span></div>`,
        )
        .join("");
  }
  if (foot && rtkAssets) {
    foot.textContent =
      `${rtkAssets.provenance.source} · ${rtkAssets.provenance.totalBytes.toLocaleString()} B · ` +
      `${rtkResult.baseStation} to ${rtkResult.roverStation} · public IGS data attribution`;
  }
  updateNetPill();
}

function drawRtkCanvas(progress = 1): void {
  const canvas = document.getElementById("rtk-canvas") as HTMLCanvasElement | null;
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  if (Math.min(rect.width, rect.height) <= 60) return;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);
  ctx.fillStyle = "rgba(5, 7, 13, 0.92)";
  ctx.fillRect(0, 0, rect.width, rect.height);

  const cx = rect.width * 0.5;
  const cy = rect.height * 0.5;
  const maxErr = Math.max(0.006, ...rtkConvergence.map((point) => point.errorM), rtkResult?.fixedErrorM ?? 0);
  const scale = (Math.min(rect.width, rect.height) * 0.5 - 30) / maxErr;
  ctx.strokeStyle = "rgba(53, 224, 216, 0.08)";
  ctx.lineWidth = 1;
  for (let ring = 1; ring <= 3; ring++) {
    ctx.beginPath();
    ctx.arc(cx, cy, (ring / 3) * maxErr * scale, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.strokeStyle = "rgba(94, 242, 160, 0.5)";
  ctx.beginPath();
  ctx.moveTo(cx - 12, cy);
  ctx.lineTo(cx + 12, cy);
  ctx.moveTo(cx, cy - 12);
  ctx.lineTo(cx, cy + 12);
  ctx.stroke();
  ctx.font = "11px IBM Plex Mono, monospace";
  ctx.fillStyle = "rgba(207, 233, 236, 0.85)";
  ctx.fillText("ITRF TRUTH", cx + 15, cy - 9);
  ctx.fillStyle = "#7d9aa0";
  ctx.fillText(`${(maxErr * 1000).toFixed(1)} mm dX/dY`, 10, 17);

  if (!rtkResult || rtkConvergence.length === 0) return;
  const shown = Math.max(1, Math.floor(rtkConvergence.length * Math.max(0, Math.min(1, progress))));
  // Segment-by-segment alpha ramp: the earliest float epochs draw faint and
  // the newest bright, so the wander reads as convergence toward the fix
  // rather than as noise.
  ctx.lineWidth = 1.4;
  let prevX = 0;
  let prevY = 0;
  for (let i = 0; i < shown; i++) {
    const point = rtkConvergence[i];
    const x = cx + (point.baselineM[0] - rtkResult.truthBaselineM[0]) * scale;
    const y = cy - (point.baselineM[1] - rtkResult.truthBaselineM[1]) * scale;
    if (i > 0) {
      const t = i / Math.max(1, rtkConvergence.length - 1);
      ctx.strokeStyle = `rgba(53, 224, 216, ${(0.16 + 0.6 * t).toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(prevX, prevY);
      ctx.lineTo(x, y);
      ctx.stroke();
    }
    prevX = x;
    prevY = y;
  }

  const last = rtkConvergence[shown - 1];
  const lx = cx + (last.baselineM[0] - rtkResult.truthBaselineM[0]) * scale;
  const ly = cy - (last.baselineM[1] - rtkResult.truthBaselineM[1]) * scale;
  ctx.fillStyle = "#35e0d8";
  ctx.shadowColor = "#35e0d8";
  ctx.shadowBlur = 10;
  ctx.beginPath();
  ctx.arc(lx, ly, 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;

  const fx = cx + (rtkResult.fixedBaselineM[0] - rtkResult.truthBaselineM[0]) * scale;
  const fy = cy - (rtkResult.fixedBaselineM[1] - rtkResult.truthBaselineM[1]) * scale;
  ctx.fillStyle = "#ffb347";
  ctx.shadowColor = "#ffb347";
  ctx.shadowBlur = 14;
  ctx.beginPath();
  ctx.arc(fx, fy, 5.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.fillStyle = "#eafcff";
  ctx.fillText(`${fmtLen(rtkResult.fixedErrorM)} FIXED`, fx + 8, fy - 7);
}

function startRtkPlotAnimation(): void {
  if (rtkPlotRaf) cancelAnimationFrame(rtkPlotRaf);
  rtkPlotStart = performance.now();
  const tick = (now: number) => {
    const t = Math.min(1, (now - rtkPlotStart) / 900);
    drawRtkCanvas(1 - Math.pow(1 - t, 3));
    if (t < 1) rtkPlotRaf = requestAnimationFrame(tick);
    else rtkPlotRaf = 0;
  };
  rtkPlotRaf = requestAnimationFrame(tick);
}

function nextPaint(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

async function runRtkPanel(): Promise<void> {
  if (!rtkAssets || rtkState.running) return;
  rtkResult = null;
  rtkConvergence = [];
  rtkState = beginRtkPanelRun(rtkState, performance.now());
  renderRtkPanel();
  await nextPaint();
  try {
    rtkState = advanceRtkPanelPhase(rtkState, "building");
    renderRtkPanel();
    await nextPaint();
    rtkState = advanceRtkPanelPhase(rtkState, "float");
    renderRtkPanel();
    await nextPaint();
    const result = solveRtkDemo(rtkAssets);
    rtkResult = result;
    rtkConvergence = buildRtkConvergencePoints(result.convergence, result.truthBaselineM);
    rtkState = advanceRtkPanelPhase(rtkState, "fixed");
    renderRtkPanel();
    await nextPaint();
    rtkState = completeRtkPanelRun(rtkState, performance.now());
    renderRtkPanel();
    startRtkPlotAnimation();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    rtkState = failRtkPanelRun(rtkState, msg, performance.now());
    showError("RTK solve failed", e);
    renderRtkPanel();
  }
}

// ---- IONEX TEC -------------------------------------------------------------
function toggleTec(on: boolean) {
  markGlobeFramingDirty();
  if (!tecField || !globe) return; // applied once both exist
  globe.setTec(tecField, on);
  const ep = new Date((tecField.epochJ2000S + 946728000) * 1000);
  $("tec-stats").innerHTML = `<span>${tecField.min.toFixed(1)}–${tecField.max.toFixed(1)} TECU</span><span>${ep.toISOString().slice(0, 16).replace("T", " ")}Z</span>`;
  refreshSlant();
}

function drawTecMap(field: TecField, canvas: HTMLCanvasElement, scaleEl: HTMLElement) {
  const W = field.lon.length;
  const H = field.lat.length;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(W, H);
  const span = field.max - field.min || 1;
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const v = field.vtec[j][i];
      const idx = (j * W + i) * 4;
      if (!Number.isFinite(v)) {
        img.data[idx + 3] = 0;
        continue;
      }
      const [r, g, b] = turbo((v - field.min) / span);
      img.data[idx] = r;
      img.data[idx + 1] = g;
      img.data[idx + 2] = b;
      img.data[idx + 3] = 235;
    }
  }
  ctx.putImageData(img, 0, 0);
  const stops: string[] = [];
  for (let i = 0; i <= 10; i++) stops.push(`${turboCss(i / 10)} ${i * 10}%`);
  scaleEl.style.background = `linear-gradient(90deg, ${stops.join(",")})`;
}

function refreshSlant() {
  const out = $("slant-out");
  const toggle = ($("tec-toggle") as HTMLInputElement).checked;
  if (!toggle || !tecField || !observer) {
    out.innerHTML = "";
    return;
  }
  const top = visible[0];
  if (!top) {
    out.innerHTML = '<div class="muted">no satellite above horizon</div>';
    return;
  }
  try {
    const d = slantDelayM(tecField, observer.lat, observer.lon, top.az, top.el);
    out.innerHTML = [
      ["PIERCE", `${observer.lat.toFixed(1)}°, ${observer.lon.toFixed(1)}°`],
      ["TARGET", `${top.prn} · el ${top.el.toFixed(1)}°`],
      ["SLANT IONO DELAY", `${d.toFixed(3)} m @ L1`],
    ]
      .map(
        ([k, v]) =>
          `<div class="so-row"><span class="k">${k}</span><span class="v ${k.includes("DELAY") ? "hi" : ""}">${v}</span></div>`,
      )
      .join("");
  } catch {
    out.innerHTML = '<div class="muted">observer outside IONEX coverage</div>';
  }
}

// ===========================================================================
// ASTRODYNAMICS LAB: terminator overlay, coverage map, conjunction, IOD
// ===========================================================================

// ---- day-night terminator --------------------------------------------------
// Refresh the globe's sub-solar marker + terminator ring from the engine's
// analytic Sun ephemeris at `now`, and update the panel's lat/lon readout.
function updateTerminator(now: Date): void {
  const ss = subSolarLL(now);
  globe?.setSubSolar(ss.lat, ss.lon, true);
  const ns = ss.lat >= 0 ? "N" : "S";
  const ew = ss.lon >= 0 ? "E" : "W";
  const r = document.getElementById("term-readout");
  if (r) r.textContent = `sub-solar ${Math.abs(ss.lat).toFixed(1)}°${ns} ${Math.abs(ss.lon).toFixed(1)}°${ew}`;
}

function toggleTerminator(on: boolean): void {
  markGlobeFramingDirty();
  terminatorOn = on;
  if (on) {
    updateTerminator(new Date());
  } else {
    // The toggle works before the globe exists, and after the element sets
    // fail to load; a later globe starts with the marker hidden.
    globe?.setSubSolar(0, 0, false);
    const r = document.getElementById("term-readout");
    if (r) r.textContent = "sub-solar point off";
  }
}

// ---- shared: satellite <select> options ------------------------------------
// Build <option>s for every loaded satellite, value = index into `sats`.
function satOptions(selectedIdx: number): string {
  return sats
    .map(
      (s, i) =>
        `<option value="${i}"${i === selectedIdx ? " selected" : ""}>${s.prn} · ${s.constellation}</option>`,
    )
    .join("");
}

function buildLabControls(): void {
  const a = document.getElementById("conj-a") as HTMLSelectElement | null;
  const iod = document.getElementById("iod-sat") as HTMLSelectElement | null;
  if (a) a.innerHTML = satOptions(0);
  if (iod) iod.innerHTML = satOptions(0);
}

// Trailing-edge debounce: coalesces a burst of calls (slider drags, rapid
// select changes) into a single invocation after `ms` of quiet. Shared by every
// Lab panel's live-update wiring so dragging a control recomputes smoothly
// instead of on every pixel.
function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  let t: ReturnType<typeof setTimeout> | undefined;
  return (...args: A) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// ---- coverage heat map -----------------------------------------------------
let coverageBusy = false;
async function runCoverage(): Promise<void> {
  if (coverageBusy) return;
  coverageBusy = true;
  $("coverage-stats").textContent = "rasterizing global look angles…";
  try {
    const mask = Number(($("coverage-mask") as HTMLInputElement).value) || 0;
    const t0 = performance.now();
    // 2 deg latitude x 2 deg longitude raster (one batched propagation, then
    // per-cell elevation arithmetic), fine enough to read the coverage banding.
    const res = await observeApi.coverage(nowMicros(new Date()), mask, 2, 2);
    const ms = performance.now() - t0;
    drawCoverageMap(res, $("coverage-map") as HTMLCanvasElement, $("coverage-scale"));
    $("coverage-stats").innerHTML =
      `<span>${res.satCount} satellites · ≥${res.minElevationDeg}° · ${res.maxCount} max in view</span>` +
      `<span>${res.meanCount.toFixed(1)} avg · ${ms.toFixed(0)} ms</span>`;
    updateNetPill();
  } catch (e) {
    showError("coverage compute failed", e);
    $("coverage-stats").textContent = "coverage compute failed";
  } finally {
    coverageBusy = false;
  }
}

function drawCoverageMap(res: CoverageResult, canvas: HTMLCanvasElement, scaleEl: HTMLElement): void {
  const W = res.width;
  const H = res.height;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(W, H);
  const span = res.maxCount || 1;
  for (let lat = 0; lat < H; lat++) {
    // counts are lat-ascending (south first); draw north-up by flipping the row.
    const y = H - 1 - lat;
    for (let lon = 0; lon < W; lon++) {
      const v = res.counts[lat * W + lon];
      const [r, g, b] = turbo(v / span);
      const idx = (y * W + lon) * 4;
      img.data[idx] = r;
      img.data[idx + 1] = g;
      img.data[idx + 2] = b;
      img.data[idx + 3] = 235;
    }
  }
  ctx.putImageData(img, 0, 0);
  const stops: string[] = [];
  for (let i = 0; i <= 10; i++) stops.push(`${turboCss(i / 10)} ${i * 10}%`);
  scaleEl.style.background = `linear-gradient(90deg, ${stops.join(",")})`;
}

// ---- conjunction / TCA catalog screen --------------------------------------
// One primary is screened against the entire loaded constellation in a single
// batched `screenTcaCandidates` call (the engine propagates the primary and
// every secondary across the window at once), then the nearest approaches are
// listed. Screening the whole fleet per click is the batch-API path, not a
// per-pair loop.
const CONJ_THRESHOLD_KM = 5000; // report local minima closer than this
const CONJ_TOP_N = 6;
let conjBusy = false;
async function runConjunction(): Promise<void> {
  if (conjBusy) return;
  const ai = Number(($("conj-a") as HTMLSelectElement).value);
  const primary = sats[ai];
  const out = $("conj-out");
  if (!primary) return;
  conjBusy = true;
  out.classList.remove("is-hit");
  out.innerHTML = '<div class="muted">propagating the primary against the whole fleet…</div>';
  try {
    // Every other satellite is a secondary; keep a parallel label array so each
    // returned secondaryIndex maps straight back to its PRN.
    const secondaries: { line1: string; line2: string }[] = [];
    const secLabels: Sat[] = [];
    sats.forEach((s, i) => {
      if (i === ai) return;
      const [line1, line2] = s.tle.toLines();
      secondaries.push({ line1, line2 });
      secLabels.push(s);
    });
    const [pl1, pl2] = primary.tle.toLines();
    const hours = Number(($("conj-window") as HTMLSelectElement).value) || 24;
    const start = nowMicros(new Date());
    const end = start + BigInt(Math.round(hours * 3600)) * 1_000_000n;
    const t0 = performance.now();
    const res = await observeApi.screenConjunctions(
      pl1,
      pl2,
      secondaries,
      start,
      end,
      CONJ_THRESHOLD_KM,
      undefined,
      CONJ_TOP_N,
    );
    const ms = performance.now() - t0;
    if (res.hits.length === 0) {
      out.innerHTML = `<div class="muted">no approach within ${CONJ_THRESHOLD_KM} km of ${primary.prn} across ${secondaries.length} satellites in this window</div>`;
      updateNetPill();
      return;
    }
    const nearest = res.hits[0];
    const missLabel =
      nearest.missKm < 1 ? `${(nearest.missKm * 1000).toFixed(1)} m` : `${nearest.missKm.toFixed(0)} km`;
    const rows = res.hits
      .map((h: ConjunctionHit) => {
        const s = secLabels[h.secondaryIndex];
        const prn = s ? s.prn : `#${h.secondaryIndex}`;
        const t = new Date(h.tcaIso).toISOString().slice(5, 16).replace("T", " ");
        return (
          `<div class="so-row"><span class="k">${primary.prn} ↔ ${prn}</span>` +
          `<span class="v">${h.missKm.toFixed(0)} km · ${t}Z</span></div>`
        );
      })
      .join("");
    out.classList.add("is-hit");
    out.innerHTML =
      `<div class="lab-headline">${missLabel}</div>` +
      `<div class="so-row"><span class="k">CLOSEST ${primary.prn} ↔ ${secLabels[nearest.secondaryIndex]?.prn ?? ""}</span>` +
      `<span class="v hi">${nearest.relSpeedKmS.toFixed(2)} km/s</span></div>` +
      `<div class="subhead">${res.screened} SATELLITES SCREENED · ${res.totalHits} APPROACHES &lt; ${CONJ_THRESHOLD_KM} KM · ${ms.toFixed(0)} ms</div>` +
      rows;
    updateNetPill();
  } catch (e) {
    showError("conjunction screen failed", e);
    out.innerHTML = '<div class="muted">conjunction screen failed: see console</div>';
  } finally {
    conjBusy = false;
  }
}

// ---- initial orbit determination -------------------------------------------
function fmtElementsRows(rec: OrbitRecovery): string {
  const fmt = (v: number, dp: number) => (Number.isFinite(v) ? v.toFixed(dp) : "—");
  const rows: [string, (e: OrbitElements) => string][] = [
    ["a (km)", (e) => fmt(e.aKm, 1)],
    ["e", (e) => fmt(e.ecc, 5)],
    ["i (°)", (e) => fmt(e.inclDeg, 3)],
    ["RAAN (°)", (e) => fmt(e.raanDeg, 3)],
    ["argp (°)", (e) => fmt(e.argpDeg, 3)],
    ["ν (°)", (e) => fmt(e.nuDeg, 3)],
  ];
  return rows
    .map(
      ([k, f]) =>
        `<tr><td>${k}</td><td class="coe-recovered">${f(rec.recovered)}</td><td class="coe-val">${f(rec.truth)}</td></tr>`,
    )
    .join("");
}

function runIod(): void {
  const idx = Number(($("iod-sat") as HTMLSelectElement).value);
  const s = sats[idx];
  const out = $("iod-out");
  if (!s) return;
  requestAnimationFrame(() => {
    try {
      const step = Number(($("iod-step") as HTMLInputElement).value) || 10;
      const rec = recoverOrbit(s.tle, step);
      out.classList.add("is-hit");
      out.innerHTML =
        `<div class="so-row"><span class="k">${s.prn} · ${s.constellation}</span>` +
        `<span class="v">3 positions · ${rec.stepMin} min apart</span></div>` +
        `<table class="coe-table"><thead><tr><th>ELEMENT</th><th>RECOVERED</th><th>TRUE</th></tr></thead>` +
        `<tbody>${fmtElementsRows(rec)}</tbody></table>` +
        [
          ["VELOCITY ERROR", `${rec.velErrorMs.toFixed(3)} m/s`],
          ["COPLANARITY", `${rec.coplanarityDeg.toFixed(4)}°`],
        ]
          .map(([k, v]) => `<div class="so-row"><span class="k">${k}</span><span class="v hi">${v}</span></div>`)
          .join("");
    } catch (e) {
      showError("orbit recovery failed", e);
      out.innerHTML = '<div class="muted">orbit recovery failed: see console</div>';
    }
  });
}

// ===========================================================================
// MARKETING SECTIONS: hero install switcher, language interfaces, grids, footer
// ===========================================================================

let heroLang: LangId = "rust";
function buildHeroSwitcher() {
  const tabs = $("hero-lang-tabs");
  tabs.innerHTML = LANGUAGES.map(
    (l) => `<button class="lang-pill${l.id === heroLang ? " active" : ""}" data-lang="${l.id}" role="tab">${l.name}</button>`,
  ).join("");
  tabs.querySelectorAll<HTMLButtonElement>(".lang-pill").forEach((b) => {
    b.addEventListener("click", () => setHeroLang(b.dataset.lang as LangId));
  });
  setHeroLang(heroLang);
}
function setHeroLang(id: LangId) {
  heroLang = id;
  const l = LANGUAGES.find((x) => x.id === id)!;
  $("hero-install-cmd").textContent = l.install;
  $("hero-install-from").textContent = l.installNote;
  $("hero-lang-tabs")
    .querySelectorAll<HTMLButtonElement>(".lang-pill")
    .forEach((b) => b.classList.toggle("active", b.dataset.lang === id));
}

let ifLang: LangId = "rust";
let ifCap: CapId = "propagate";
function buildInterfaces() {
  const langTabs = $("if-lang-tabs");
  langTabs.innerHTML = LANGUAGES.map(
    (l) => `<button class="lang-pill${l.id === ifLang ? " active" : ""}" data-lang="${l.id}" role="tab"><span class="lp-name">${l.name}</span><span class="lp-tag">.${l.tag}</span></button>`,
  ).join("");
  langTabs.querySelectorAll<HTMLButtonElement>(".lang-pill").forEach((b) => {
    b.addEventListener("click", () => {
      ifLang = b.dataset.lang as LangId;
      renderInterfaces();
    });
  });

  const capTabs = $("if-cap-tabs");
  capTabs.innerHTML = CAPABILITIES.map(
    (c) => `<button class="cap-pill${c.id === ifCap ? " active" : ""}" data-cap="${c.id}" role="tab">${c.label}</button>`,
  ).join("");
  capTabs.querySelectorAll<HTMLButtonElement>(".cap-pill").forEach((b) => {
    b.addEventListener("click", () => {
      ifCap = b.dataset.cap as CapId;
      renderInterfaces();
    });
  });

  const copyBtn = document.getElementById("if-copy");
  if (copyBtn) {
    copyBtn.addEventListener("click", async () => {
      const l = LANGUAGES.find((x) => x.id === ifLang)!;
      try {
        await navigator.clipboard.writeText(stripFold(l.caps[ifCap]));
        copyBtn.textContent = "Copied ✓";
      } catch {
        copyBtn.textContent = "Copy failed";
      }
      setTimeout(() => (copyBtn.textContent = "Copy"), 1500);
    });
  }

  renderInterfaces();
}
// Render a snippet to highlighted HTML. If it carries a foldable data literal
// (the SP3 ephemeris), the bulky block is highlighted and tucked into a
// default-collapsed <details>, leaving the surrounding code fully visible.
function codeHtml(code: string, lang: LangId): string {
  const parts = splitFold(code);
  if (!parts) return highlight(code, lang);
  const lineCount = parts.data.split("\n").length;
  return (
    highlight(parts.head, lang) +
    '<details class="code-fold">' +
    `<summary class="code-fold-summary">show SP3 data (${lineCount} lines)</summary>` +
    `<span class="code-fold-body">${highlight(parts.data, lang)}\n</span>` +
    "</details>" +
    highlight(parts.tail, lang)
  );
}
function renderInterfaces() {
  const l = LANGUAGES.find((x) => x.id === ifLang)!;
  const cap = CAPABILITIES.find((c) => c.id === ifCap)!;
  $("if-code").innerHTML = codeHtml(l.caps[ifCap], ifLang);
  $("if-filename").textContent = l.filename;
  $("if-cap-blurb").textContent = cap.blurb;
  $("if-install").textContent = l.install;
  const reg = $("if-registry") as HTMLAnchorElement;
  reg.href = l.registry;
  reg.textContent = l.registryLabel + " ↗";
  $("if-lang-tabs")
    .querySelectorAll<HTMLButtonElement>(".lang-pill")
    .forEach((b) => b.classList.toggle("active", b.dataset.lang === ifLang));
  $("if-cap-tabs")
    .querySelectorAll<HTMLButtonElement>(".cap-pill")
    .forEach((b) => b.classList.toggle("active", b.dataset.cap === ifCap));
}

const CAP_CARDS: [string, string][] = [
  ["SPP", "Single-point positioning from pseudoranges, with broadcast ionosphere and troposphere corrections and robust outlier handling."],
  ["RTK", "Carrier-phase real-time kinematic baselines (float and integer-fixed ambiguities), including moving-baseline between two moving platforms."],
  ["PPP", "Precise point positioning with a full correction stack: tides, phase wind-up, and satellite antenna offsets."],
  ["DGNSS", "Differential positioning from a reference station's pseudorange corrections."],
  ["SBAS", "Satellite-based augmentation corrections for ranging and integrity."],
  ["INTEGRITY", "RAIM and fault detection-and-exclusion, multi-constellation ARAIM (MHSS protection levels for LPV-200), and SBAS protection levels per DO-229."],
  ["ERROR BOUNDS", "Covariance-derived error bounds (CEP, R95, SEP, error ellipse) with weak-geometry observability classification on every solve and per-observation reliability (minimal detectable bias, with zero-redundancy observations reported uncheckable), so bounds stay wide or flagged instead of manufacturing confidence."],
  ["DOP", "Geometric dilution of precision from receiver-satellite line-of-sight geometry."],
  ["TRACK FILTERING", "A covariance-weighted track filter for position fixes, no IMU required: fixes arriving with wide covariances get low weight, so weak-geometry spikes cannot pull the track, and a fixed-interval smoother polishes the result. The same engine cleans a real phone GPS track in the companion notebook."],
  ["GNSS/INS FUSION", "Strapdown mechanization with error-state EKF and UKF filtering: loose and tight coupling valid from a single satellite, robust updates that reweight outliers per the published schemes, and an RTS smoother. Field behavior is pinned by simulator-backed tests: the tests cover outliers, outages, and covariance consistency with few satellites."],
  ["GEOFENCING", "Uncertainty-aware geodesic geofencing: containment and crossing probabilities computed from the position covariance, with hysteresis for alert stability, so fences stop lying exactly when positions are worst."],
  ["SOURCE LOCALIZATION", "Locate an emission event (acoustic, seismic, or RF) from arrival times at a network of known sensors: robust time-of-arrival and TDOA multilateration with a closed-form initializer, a generalized dilution-of-precision, and a Cramer-Rao bound for sensor-placement analysis."],
  ["SIDEREAL FILTERING", "Repeating-geometry multipath removal: per-satellite orbit repeat lag from the ephemeris, phase-stacked template subtraction built only from prior cycles, and a periodicity diagnostic that separates a 24h00m thermal signature from a 23h56m geometry signature in the data."],
  ["GEODETIC TIME SERIES", "Robust station velocity by the MIDAS estimator, trajectory fitting with annual and semiannual terms and offsets, step detection, and network motion fields with common-mode removal; series too short to support a rate return a typed error, not a confident number."],
  ["ESTIMATION PRIMITIVES", "Tracking and detection building blocks: alpha-beta and scalar-Kalman level-and-rate filters, innovation gating with NIS monitoring, robust MAD and EWMA statistics, and constant-false-alarm-rate detection thresholds."],
  ["RINEX", "Observation, navigation, and clock files parsed across RINEX 3 and 4, including CNAV and CNAV2 broadcast messages."],
  ["QUALITY CONTROL", "A teqc-style quality pass over observation data: per-satellite and per-signal completeness, data gaps, signal-strength (SNR and SSI) statistics, MP1/MP2 multipath validated against teqc, cycle-slip and clock-jump flags, and a coded RINEX lint with mechanical repair, rendered as a text, JSON, or HTML report. Reads RINEX 2, 3, 4 and Hatanaka/CRINEX."],
  ["RTCM", "Real-time RTCM 3.x correction streams: MSM observations, station coordinates, and broadcast ephemeris, decoded and re-encoded, with carrier-phase lock-time indicators mapped to RINEX loss-of-lock the way real converters should."],
  ["NTRIP", "Streaming NTRIP caster client that feeds those RTCM corrections straight into the solve, with NMEA receiver output parsed on the way in."],
  ["SSR / HAS", "State-space orbit, clock, and code and phase bias corrections from real-time SSR and Galileo HAS streams."],
  ["ANTEX", "Antenna phase-center offsets and variation patterns from ANTEX."],
  ["ATMOSPHERE", "Troposphere (Saastamoinen with Niell/VMF mapping) and ionosphere (Klobuchar, IONEX maps, and Galileo NeQuick-G) path delays."],
  ["TERRAIN", "DTED terrain-elevation lookup with one-call tile fetch for observer and target heights, returned as orthometric heights with explicit, fail-closed conversion to ellipsoidal height through the EGM96 geoid. Terrain stores memory-map at open - constant memory even for a 30+ GB store, demand-paged by query region - with checksummed content, caller-attested digests for platform-verified mounts, and on-demand escalation back to a full verification pass."],
  ["GEODESY", "Geodesic direct and inverse problems on the WGS84 ellipsoid after Karney, robust through antipodal and near-conjugate cases, an epoch-aware terrestrial reference frame catalog with published ITRF and ETRF Helmert parameter sets, and EGM2008 geoid grids alongside EGM96."],
  ["FRAMES + TIME", "TEME, GCRS, and ITRS transforms with IAU time scales, plus geoid undulation and orthometric heights."],
  ["CLOCK STABILITY", "Allan-family frequency stability for receiver and reference clocks: overlapping and modified Allan deviation, Hadamard deviation, and time deviation, with per-octave power-law noise identification and a five-coefficient fit, per IEEE-1139."],
  ["SCENARIO SIMULATION", "A deterministic scenario simulator with a per-term error budget: bit-reproducible synthetic observables plus a ground-truth ledger that attributes every metre of solver error to clock, ionosphere, troposphere, noise, or multipath."],
  ["SIGNAL ANALYSIS", "Closed-form navigation-signal figures of merit: BPSK and BOC spectra, spectral separation coefficients, DLL thermal-noise jitter, and multipath error envelopes, validated against published constants."],
  ["SGP4", "Two-line element propagation in the TEME frame, batched and parallelized across satellites and epochs."],
  ["FORCE MODELS", "Compose zonal harmonics through J6, Sun and Moon third-body gravity, cannonball solar radiation pressure, relativistic correction, and NRLMSISE-00 drag. Radiation pressure supports apparent-disc and conical shadows."],
  ["GNSS ATTITUDE", "Evaluate block-specific yaw laws along a satellite trajectory, including noon, midnight, and shadow turns. Output includes nominal yaw, Sun elevation, and body and Sun-fixed axes."],
  ["EMPIRICAL SOLAR RADIATION PRESSURE", "ECOM1 and ECOM2 model GNSS solar radiation pressure with empirical coefficients, configurable Earth and Moon shadows, and partial derivatives for estimation."],
  ["ICGEM GRAVITY", "Read static and time-variable gravity fields and evaluate them with the Holmes–Featherstone recursion. Supports EGM2008 through degree 2190."],
  ["ANALYTIC PROPAGATION", "Propagate orbits with the Eckstein–Hechler and Brouwer–Lyddane zonal theories, with conversions between mean and osculating elements."],
  ["ORBITAL DECAY", "Atmospheric-drag modeling with orbital-lifetime and reentry estimation, driven by space-weather indices."],
  ["ORBIT FIT", "Batch least squares fits the initial state and selected force parameters, including solar radiation pressure scale and empirical accelerations. Variational equations supply partials, and the fit reports radial, along-track, and cross-track residuals and covariance. Sparse state-only fits can report unbounded covariance."],
  ["PRECISE ORBITS", "Combine SP3 orbits from multiple centers with per-cell consensus, outlier rejection, and epoch-aware frame reconciliation. Per-epoch provenance identifies the selected center and why it was selected. Continuity tests use hold-out interpolation residuals and can report defects over a specified time window."],
  ["PREDICTED ORBIT SCORING", "Score predicted SP3, broadcast, or propagated orbits against final SP3. Report radial, transverse, and normal errors and signal-in-space range error by prediction horizon."],
  ["IOD", "Initial orbit determination from three position or angle-only observations (Gibbs, Herrick-Gibbs, Gauss)."],
  ["ELEMENTS", "State-vector to classical orbital-element conversion, plus reduced-orbit fitting and TLE mean-element fitting, with mean, eccentric, and true anomaly conversions and equinoctial elements."],
  ["RELATIVE MOTION", "RIC, RTN, and LVLH relative frames with Clohessy-Wiltshire rendezvous between two spacecraft."],
  ["COVARIANCE", "Six-by-six orbit covariance propagation with process noise and frame transport, feeding the collision-probability integration."],
  ["CONJUNCTION", "Close-approach screening with collision probability, plus reading and writing CCSDS messages: CDM, OMM, OEM, and OPM."],
  ["IERS 2010 EARTH ORIENTATION", "Transform between GCRF and ITRF from daily Earth-orientation parameters, with celestial pole offsets, subdaily corrections, and length-of-day rotation rates."],
  ["JPL DE EPHEMERIDES", "Read JPL DE binary ephemerides for geocentric GCRF Sun and Moon states. Use them in third-body gravity, radiation pressure, eclipses, and solid Earth tides."],
  ["SPK", "JPL/NAIF SPK (.bsp) ephemeris kernels with precise state interpolation for planets and spacecraft."],
  ["PASSES", "Acquisition and loss-of-signal pass prediction with azimuth, elevation, and range, from TLEs or precise SP3 orbits."],
  ["APPARENT PLACES", "Apparent right ascension and declination with topocentric azimuth and elevation for the Sun, Moon, and planets from any observer, plus angular separation and position angle."],
  ["ALMANAC", "Equinoxes, solstices, moon phases, planetary oppositions and conjunctions, meridian transits, and solar and lunar eclipse search."],
  ["ECLIPSE + EVENTS", "Compute shadow fractions for Earth and Moon occultations, including simultaneous eclipses, and find umbra and penumbra crossings. Also supports rise and set searches, the day-night terminator, and sub-observer geometry."],
  ["RF LINK", "Link-budget analysis and Doppler for the satellite-to-ground path."],
];
function buildCapabilities() {
  $("cap-grid").innerHTML = CAP_CARDS.map(
    ([t, d]) =>
      `<div class="cap-card"><h3>${t === "TRACK FILTERING" ? `<a href="#track-cleanup-panel">${t}</a>` : t}</h3><p>${d}</p></div>`,
  ).join("");
}

function buildValidation() {
  $("valid-grid").innerHTML = VALID_CARDS.map(validationCardHtml).join("");
}

function buildFooterInstall() {
  $("foot-install").innerHTML = LANGUAGES.map(
    (l) =>
      `<a class="install" href="${l.registry}" target="_blank" rel="noopener"><span class="ip">${l.name}</span>${l.install}</a>`,
  ).join("");
}

// ===========================================================================
// FULLSCREEN OVERLAY: progressive depth per live panel
// ===========================================================================
let overlayPanel: string | null = null;

// An expanded panel follows its exhibit's load state like the inline panel:
// when the exhibit's inputs arrive or fail, an open overlay showing it redraws
// once. Nothing redraws otherwise.
const OVERLAY_EXHIBIT: Record<string, Exhibit> = {
  solve: "solve",
  sky: "constellation",
  globe: "constellation",
  tec: "tec",
};
function refreshOverlayFor(exhibit: Exhibit): void {
  if (!overlayPanel || OVERLAY_EXHIBIT[overlayPanel] !== exhibit) return;
  if (overlayPanel === "solve") refreshSolveOverlay();
  else if (overlayPanel === "sky") renderSkyOverlayTable();
  else if (overlayPanel === "globe") refreshGlobeOverlay();
  else if (overlayPanel === "tec") refreshTecOverlay();
}

// Several inline panels carry live, already-wired controls: the solve
// correction set + elevation mask + run button, the day/night terminator
// toggle, and the TEC layer toggle. When a panel is maximized we MOVE those
// real DOM nodes into the overlay instead of cloning them, so every event
// handler and the shared solve/mask state stay attached and the expanded view
// uses the same controls as the inline panel (no duplicate ids, no re-wiring, no
// drift). An anchor comment marks each node's home so it returns to the exact
// spot when the overlay closes.
const relocations: { node: HTMLElement; anchor: Comment }[] = [];
function relocate(node: HTMLElement | null, dest: HTMLElement): void {
  if (!node) return;
  const anchor = document.createComment("relocated-control");
  node.parentNode?.insertBefore(anchor, node);
  dest.appendChild(node);
  relocations.push({ node, anchor });
}
function restoreRelocations(): void {
  for (const { node, anchor } of relocations.splice(0)) {
    anchor.parentNode?.replaceChild(node, anchor);
  }
}

function openOverlay(panel: string) {
  overlayPanel = panel;
  const ov = $("overlay");
  ov.hidden = false;
  document.body.classList.add("overlay-open");
  if (panel === "globe") {
    document.body.classList.add("globe-focus");
    markGlobeFramingDirty();
  }
  const titles: Record<string, string> = {
    solve: "SOLVE · RAW VS SELECTED CONFIG AT ONE MASK · DOP · RESIDUALS",
    sky: "OBSERVER SKYPLOT · PER-SATELLITE AZ / EL / RANGE",
    globe: "LIVE CONSTELLATION · VALIDATED FRAME PIPELINE",
    tec: "IONEX · GLOBAL VERTICAL TEC · SLANT DELAY",
    attitude: "GNSS ATTITUDE · GPS YAW",
  };
  $("overlay-title").textContent = titles[panel] || "PANEL";
  if (panel === "solve") renderSolveOverlay();
  else if (panel === "sky") renderSkyOverlay();
  else if (panel === "globe") {
    renderGlobeOverlay();
    // The page, and the expand button with it, is hidden behind the focus view.
    $("overlay-close").focus();
  } else if (panel === "tec") renderTecOverlay();
  else if (panel === "attitude") {
    const body = $("overlay-body");
    relocate($("attitude-content"), body);
    const table = document.createElement("div");
    table.className = "attitude-samples";
    body.appendChild(table);
    showAttitudeSamples?.(table);
    $("overlay-close").focus();
  }
  updateSkyLoopState();
}

function closeOverlay() {
  const wasAttitude = overlayPanel === "attitude";
  const wasGlobe = overlayPanel === "globe";
  overlayPanel = null;
  $("overlay").hidden = true;
  if (document.body.classList.contains("globe-focus")) {
    document.body.classList.remove("globe-focus");
    markGlobeFramingDirty();
  }
  document.body.classList.remove("overlay-open");
  if (ovSky) {
    ovSky.dispose();
    ovSky = null;
  }
  // Return any live controls we moved into the overlay to their inline homes
  // BEFORE wiping the overlay body, or innerHTML = "" would destroy them.
  restoreRelocations();
  if (wasAttitude) {
    showAttitudeSamples?.(null);
    document.querySelector<HTMLButtonElement>('.maximize[data-panel="attitude"]')?.focus();
  }
  if (wasGlobe) document.querySelector<HTMLButtonElement>('.maximize[data-panel="globe"]')?.focus();
  $("overlay-body").innerHTML = "";
  updateSkyLoopState();
}

// Shell builder, run once when the solve panel is maximized: lay out a controls
// slot + a results slot, then MOVE the live, already-wired solve controls
// (correction set, elevation mask) into the overlay so the expanded view can
// reconfigure the real WASM fix exactly like the inline panel. Each control
// change updates the shared solve state; the detailed tables refresh separately
// via refreshSolveOverlay so an update never rebuilds (and so never interrupts
// a mask-slider drag) the relocated controls.
function renderSolveOverlay() {
  const body = $("overlay-body");
  body.innerHTML = `
    <div class="ov-sub">CONFIGURE THE SOLVE · each mask is solved once in this tab; correction sets select from those results</div>
    <div class="ov-solve-controls" id="ov-solve-controls"></div>
    <div id="ov-solve-results"></div>`;
  const slot = $("ov-solve-controls");
  relocate(document.querySelector<HTMLElement>("#solve-panel .solve-controls"), slot);
  refreshSolveOverlay();
}

function refreshSolveOverlay() {
  const body = document.getElementById("ov-solve-results");
  if (!body) return;
  if (!lastDual || !sppData) {
    const note = document.createElement("div");
    note.className = exhibitState.get("solve") === "failed" ? "err" : "muted";
    note.textContent = exhibitAwaiting("solve", sppData ? "solving…" : "Loading the ABMF recording…");
    body.replaceChildren(note);
    return;
  }
  const r = lastDual.raw;
  const c = lastDual.corrected;
  const p = sppData.provenance;

  const cmp: [string, string, string][] = [
    ["3D FROM RINEX HEADER POS", fmtLen(r.distanceFromHeaderM), fmtLen(c.distanceFromHeaderM)],
    ["SATS USED", `${r.usedSats.length}`, `${c.usedSats.length}`],
    ["LAT", `${r.geodetic.latDeg.toFixed(6)}°`, `${c.geodetic.latDeg.toFixed(6)}°`],
    ["LON", `${r.geodetic.lonDeg.toFixed(6)}°`, `${c.geodetic.lonDeg.toFixed(6)}°`],
    ["HEIGHT", `${r.geodetic.heightM.toFixed(2)} m`, `${c.geodetic.heightM.toFixed(2)} m`],
    ["RX CLOCK", `${(r.rxClockS * 1e3).toFixed(5)} ms`, `${(c.rxClockS * 1e3).toFixed(5)} ms`],
    ["RESID RMS", fmtLen(r.residualRmsM), fmtLen(c.residualRmsM)],
    ["COARSE STAGE", `${r.coarseMs.toFixed(3)} ms`, `${c.coarseMs.toFixed(3)} ms`],
    ["CORRECTED STAGE", "·", hasCorrectedStage(c) ? `${c.correctedMs.toFixed(3)} ms` : "·"],
    ["COMPUTE", computeCell(r, 3), computeCell(c, 3)],
  ];
  const rawCfg = activeLabelFor(r);

  const cfg = activeLabelFor(c);
  // Dilution of precision from each solve's geometry (lines of sight before the
  // final receiver update). "·" only if the geometry was rank-deficient.
  const fmtDop = (v: number | undefined) => (v === undefined ? "·" : v.toFixed(2));
  const dopRows: [string, string, string][] = [
    ["PDOP", fmtDop(r.dop?.pdop), fmtDop(c.dop?.pdop)],
    ["HDOP", fmtDop(r.dop?.hdop), fmtDop(c.dop?.hdop)],
    ["VDOP", fmtDop(r.dop?.vdop), fmtDop(c.dop?.vdop)],
    ["TDOP", fmtDop(r.dop?.tdop), fmtDop(c.dop?.tdop)],
    ["GDOP", fmtDop(r.dop?.gdop), fmtDop(c.dop?.gdop)],
  ];
  // Residuals are index-aligned to each solve's own usedSats, and the correction
  // set can change which satellites survive, so look each satellite up by PRN.
  const rawRes = new Map(r.usedSats.map((s, i) => [s, r.residualsM[i]]));
  const actRes = new Map(c.usedSats.map((s, i) => [s, c.residualsM[i]]));
  const cell = (v: number | undefined) => (v === undefined ? "·" : fmtLen(v));
  const allSats = Array.from(new Set([...r.usedSats, ...c.usedSats])).sort();
  const resid = allSats
    .map(
      (s) =>
        `<tr><td>${s}</td><td>${cell(rawRes.get(s))}</td><td>${cell(actRes.get(s))}</td></tr>`,
    )
    .join("");


  body.innerHTML = `
    <div class="hero-headline solve-headline">
      <span class="big">${c.usedSats.length} SATELLITES <span class="arrow">→</span> ${fmtLen(c.distanceFromHeaderM)} 3D FROM RINEX HEADER POSITION</span>
      <span class="sub">${cfg} · SOLVE ${computeLabel(c)}, MEASURED WHEN FIRST SOLVED · ${netNote()}</span>
    </div>
    <div class="trace">
      <span class="tr-node">RINEX OBS + BROADCAST NAV</span><span class="tr-arrow">→</span><span class="tr-node engine">solveBroadcast() · Rust→WASM</span><span class="tr-arrow">→</span><span class="tr-node">ECEF → LLH</span>
    </div>
    <div class="solve-visual">
      <canvas id="ov-solve-scatter" class="solve-scatter-canvas" aria-label="ENU solve scatter"></canvas>
      <div class="solve-scatter-key" aria-label="Solve scatter legend">
        <span><i class="raw"></i>RAW</span>
        <span><i class="iono"></i>IONO</span>
        <span><i class="tropo"></i>TROPO</span>
        <span><i class="both"></i>BOTH</span>
      </div>
    </div>
    <div class="ov-cols">
      <div class="ov-col">
        <div class="ov-sub">${rawCfg} VS ${cfg} · same ${p.obsCount}-observation epoch, same mask</div>
        <table class="ov-table">
          <thead><tr><th></th><th>${rawCfg}</th><th class="amber">${cfg}</th></tr></thead>
          <tbody>${cmp.map(([k, a, b]) => `<tr><td>${k}</td><td>${a}</td><td>${b}</td></tr>`).join("")}</tbody>
        </table>
        <div class="ov-note">${shiftNote(lastDual)} The header position is the file's APPROX POSITION XYZ.</div>
      </div>
      <div class="ov-col">
        <div class="ov-sub">DILUTION OF PRECISION</div>
        <table class="ov-table">
          <thead><tr><th></th><th>${rawCfg}</th><th class="amber">${cfg}</th></tr></thead>
          <tbody>${dopRows.map(([k, a, b]) => `<tr><td>${k}</td><td>${a}</td><td>${b}</td></tr>`).join("")}</tbody>
        </table>
        <div class="ov-sub">POST-FIT RESIDUALS</div>
        <table class="ov-table"><thead><tr><th>SAT</th><th>RAW</th><th>ACTIVE</th></tr></thead><tbody>${resid}</tbody></table>
      </div>
    </div>
    <div class="ov-prov">inputs: real IGS station ${p.station} (Guadeloupe) RINEX obs (${p.obsFile}, ${p.obsBytes.toLocaleString()} B, sha256 ${p.obsSha256.slice(0, 12)}) + broadcast nav (${p.navFile}, ${p.navBytes.toLocaleString()} B, sha256 ${p.navSha256.slice(0, 12)}) · reception epoch ${p.epochFile}${p.epochUtc ? ` (${p.epochUtc})` : ""}, GPS week ${sppData.reception.gpsWeek} second ${sppData.reception.gpsSecondOfWeekS} · elevations from broadcast states at reception${unresolvedNote()} · station ${p.stationLatDeg.toFixed(3)}°, ${p.stationLonDeg.toFixed(3)}° · ${p.constellations} · ${c.usedSats.length}/${p.obsCount} satellites used (active)</div>
  `;
  const scatter = document.getElementById("ov-solve-scatter") as HTMLCanvasElement | null;
  if (scatter && solveScatterPoints.length) drawSolveScatterCanvas(scatter, solveScatterPoints);
}

function renderSkyOverlay() {
  $("overlay-body").innerHTML = `
    <div class="ov-cols ov-sky">
      <div class="ov-col"><canvas id="ov-skyplot" class="skyplot"></canvas></div>
      <div class="ov-col">
        <div class="obs-coords" id="ov-obs-coords"></div>
        <div class="obs-stats" id="ov-obs-stats"></div>
        <div class="ov-sub">VISIBLE SATELLITES · topocentric look angles</div>
        <div class="ov-scroll"><table class="ov-table" id="ov-sky-table"></table></div>
        <div class="subhead">NEXT PASSES · 6H</div>
        <div class="pass-list" id="ov-pass-list"></div>
        <div class="ov-prov">SGP4 propagation to current UTC, then topocentric azimuth / elevation / range from the observer. Elevation mask ${maskDeg}°.</div>
      </div>
    </div>`;
  renderSkyOverlayTable();
  const top = visible.find((v) => v.el >= maskDeg)?.prn;
  const pts: SkyPoint[] = visible.map((v) => ({
    prn: v.prn,
    az: v.az,
    el: v.el,
    constellation: v.constellation,
    highlight: v.prn === top,
  }));
  ovSky = new Skyplot($("ov-skyplot") as HTMLCanvasElement, maskDeg);
  ovSky.setStatic(staticMotion);
  ovSky.setArcs(skyArcs);
  ovSky.setPoints(pts);
  updateSkyLoopState();
}

function renderSkyOverlayTable() {
  const tbl = document.getElementById("ov-sky-table");
  if (!tbl) return;
  const rows = visible
    .map(
      (v) =>
        `<tr><td style="color:${CONSTELLATION[v.constellation].css}">${v.prn}</td><td>${v.az.toFixed(2)}°</td><td>${v.el.toFixed(2)}°</td><td>${v.rangeKm.toFixed(1)} km</td></tr>`,
    )
    .join("");
  tbl.innerHTML = `<thead><tr><th>SAT</th><th>AZ</th><th>EL</th><th>RANGE</th></tr></thead><tbody>${rows}</tbody>`;
  // Mirror the inline observer readouts (coords incl. geocoded place, the
  // horizon/mask + per-constellation counts, and the upcoming passes) into the
  // fullscreen overlay so it carries everything the inline panel shows, plus the
  // full per-satellite table above.
  const mirror = (from: string, to: string) => {
    const f = document.getElementById(from);
    const t = document.getElementById(to);
    if (f && t) t.innerHTML = f.innerHTML;
  };
  mirror("obs-coords", "ov-obs-coords");
  mirror("obs-stats", "ov-obs-stats");
  mirror("pass-list", "ov-pass-list");
}

function renderGlobeOverlay() {
  // The featured globe is the page backdrop; in focus mode it is full-bleed and
  // interactive behind this near-transparent readout.
  $("overlay-body").innerHTML = `
    <div class="ov-globe">
      <div class="ov-readout">
        <div class="ov-sub" id="ov-globe-status"></div>
        <div id="ov-globe-legend"></div>
        <div id="ov-globe-controls"></div>
        <div class="ov-prov" id="ov-globe-provenance" hidden><span id="ov-globe-sources"></span> Orbits are drawn in the inertial TEME scene; ground tracks pass through the validated TEME → GCRS → ITRS frame pipeline. Drag to orbit, zoom with the + and − controls, click to set an observer.</div>
      </div>
    </div>`;
  // Bring the live day/night terminator toggle into the focused globe view so
  // the expanded panel keeps the control the inline legend panel has.
  relocate(document.querySelector<HTMLElement>("#legend-panel .term-ctl"), $("ov-globe-controls"));
  refreshGlobeOverlay();
}

function refreshGlobeOverlay(): void {
  if (overlayPanel !== "globe") return;
  const ready = exhibitState.get("constellation") === "ready";
  $("ov-globe-status").textContent = ready
    ? `TRACKED · ${sats.length} OBJECTS`
    : exhibitAwaiting("constellation", "Loading element sets…");
  $("ov-globe-legend").innerHTML = ready ? $("legend-body").innerHTML : "";
  $("ov-globe-provenance").hidden = !ready;
  // Name the provider of each group's file as the manifest records it.
  $("ov-globe-sources").textContent = tleManifest
    ? `Real element sets from ${elementSetSources(tleManifest, tleAges)}, propagated by the engine's SGP4.`
    : "Real element sets propagated by the engine's SGP4; their source is still loading.";
}

function renderTecOverlay() {
  $("overlay-body").innerHTML = `
    <div class="ov-tec">
      <canvas id="ov-tec-map" class="tec-map"></canvas>
      <div class="tec-scale" id="ov-tec-scale"></div>
      <div class="tec-stats" id="ov-tec-stats"></div>
      <div class="ov-toggle-row" id="ov-tec-controls"><span class="term-label">VERTICAL TEC LAYER ON GLOBE</span></div>
      <div class="ov-prov">Measured global vertical-TEC field from the IONEX product, rendered in-browser via <code>Ionex.slantDelay</code>. Standalone exhibit: the SPP corrected branch uses the broadcast Klobuchar model and does not consume this field.</div>
      <div class="slant-out" id="ov-slant-out"></div>
    </div>`;
  // Carry the live TEC-layer toggle into the overlay so the expanded panel keeps
  // the control the inline panel head has (drives the globe's VTEC overlay).
  relocate(document.querySelector<HTMLElement>("#tec-panel .panel-head label.toggle"), $("ov-tec-controls"));
  refreshTecOverlay();
}

function refreshTecOverlay(): void {
  if (!document.getElementById("ov-tec-stats")) return;
  if (!tecField) {
    $("ov-tec-stats").textContent = exhibitAwaiting("tec", "Loading the IONEX map…");
    return;
  }
  drawTecMap(tecField, $("ov-tec-map") as HTMLCanvasElement, $("ov-tec-scale"));
  const ep = new Date((tecField.epochJ2000S + 946728000) * 1000);
  $("ov-tec-stats").innerHTML = `<span>${tecField.min.toFixed(1)}–${tecField.max.toFixed(1)} TECU</span><span>${ep.toISOString().slice(0, 16).replace("T", " ")}Z</span>`;
  if (observer && visible[0]) {
    try {
      const top = visible[0];
      const d = slantDelayM(tecField, observer.lat, observer.lon, top.az, top.el);
      $("ov-slant-out").innerHTML = [
        ["PIERCE", `${observer.lat.toFixed(1)}°, ${observer.lon.toFixed(1)}°`],
        ["TARGET", `${top.prn} · el ${top.el.toFixed(1)}°`],
        ["SLANT IONO DELAY", `${d.toFixed(3)} m @ L1`],
      ]
        .map(([k, v]) => `<div class="so-row"><span class="k">${k}</span><span class="v ${k.includes("DELAY") ? "hi" : ""}">${v}</span></div>`)
        .join("");
    } catch {
      /* outside coverage */
    }
  }
}

// ---- shared globe placement: hero (right) and live (left) -------------------
// The globe is one shared fixed scene. While the hero is in view we frame it into
// the RIGHT stage box; while the live section is in view we frame it into the
// LEFT pane of the paired observer block. Each frame the globe is mapped (via the
// camera view offset) so it sits CENTERED in the active stage rect and fills it,
// matching how the skyplot fills its box. Both stages are interactive so they
// read as real instruments, not a backdrop. On narrow viewports the layout
// stacks: the hero globe docks into the hero stage above its readout, and the
// live globe into the live stage.
//
// The fill factors say how much of the stage box the globe fills relative to how
// it fills the full canvas (1 = same fraction). The live box is squarer and is
// the section's centerpiece, so it gets a stronger fill than the hero stage.
const HERO_FILL = 1.0;
const LIVE_FILL = 1.32;
// The docked globe's rendered diameter is LINEAR in the stage rect's height and
// the fill factor (globeRadiusForRect). On the stacked mobile layout the live
// stage frame is far shorter than a desktop column, so the desktop LIVE_FILL
// docked a tiny, unusable disc. Boost the fill on narrow/stacked viewports so the
// docked globe lands at a usable size (~ frame height x 0.52) without needing an
// oversized box. Desktop keeps LIVE_FILL exactly.
const LIVE_FILL_MOBILE = 1.85;
function liveFill(): number {
  return window.innerWidth <= 900 ? LIVE_FILL_MOBILE : LIVE_FILL;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpRect(a: DOMRect, b: DOMRect, t: number): DOMRect {
  return new DOMRect(
    lerp(a.left, b.left, t),
    lerp(a.top, b.top, t),
    lerp(a.width, b.width, t),
    lerp(a.height, b.height, t),
  );
}
// How docked the globe should be for a given STAGE rect: 1 when the stage box's
// center sits at the viewport's vertical center (with a plateau so it stays fully
// docked while the box is comfortably in view), easing to 0 as it scrolls away.
// Driven by the stage box itself, NOT the whole section: the live section is much
// taller than the viewport (paired block + the panels below), so keying off the
// section center left the globe undocked (stuck near full-canvas center = the
// right edge of the left pane, over the skyplot) exactly when the stage was
// centered in view — which also made the globe unclickable there.
function rectCenterProgress(r: DOMRect): number {
  const vh = window.innerHeight;
  const center = r.top + r.height / 2;
  const d = Math.abs(center - vh / 2);
  const plateau = vh * 0.18;
  const falloff = vh * 0.6;
  return clamp01(1 - Math.max(0, d - plateau) / falloff);
}

let heroFrameEl: HTMLElement | null = null;
let liveFrameEl: HTMLElement | null = null;
let skyplotEl: HTMLElement | null = null;
let liveReadoutEl: HTMLElement | null = null;
let lastLiveReadoutTop = Number.NaN;
let lastGlobeFrameKey = "";

function cachedEl(selector: string, current: HTMLElement | null): HTMLElement | null {
  return current ?? document.querySelector<HTMLElement>(selector);
}

function frameKey(rect: DOMRect | null, fill: number): string {
  if (!rect) return `full:${fill.toFixed(3)}`;
  const q = (v: number) => (Math.round(v * 2) / 2).toFixed(1);
  return `${q(rect.left)}:${q(rect.top)}:${q(rect.width)}:${q(rect.height)}:${fill.toFixed(3)}`;
}

function applyGlobeFrame(rect: DOMRect | null, fill = 1): void {
  const key = frameKey(rect, fill);
  if (key === lastGlobeFrameKey) return;
  lastGlobeFrameKey = key;
  globe.frameIntoRect(rect, fill);
}

// The ONE globe is a single fixed scene that stays visible the whole way down.
// It is framed into the hero's RIGHT stage while the hero is centered, eases back
// to the full-canvas CENTER through the middle marketing sections, then GLIDES
// into the LEFT pane of the skymap (live) block as that section comes up - so the
// same globe visibly travels into the frame instead of snapping or vanishing. Run
// every frame from the render loop so it tracks scroll + resize. A full-viewport
// rect maps to the centered, no-offset view, so we lerp between that and whichever
// stage is nearest.
// Tuck the LEFT pane's OBSERVER readout just under the docked globe instead of
// pinning it to the bottom of the frame (which left a big dead gap below the
// sphere). `globeCenterY` is the docked globe's center in viewport px and
// `frameRect` is the live stage frame; we drop the block a small gap below the
// sphere's bottom edge, clamped inside the frame.
function positionLiveReadout(globeCenterY: number, frameRect: DOMRect): void {
  liveReadoutEl = cachedEl(".live-stage .stage-readout", liveReadoutEl);
  const readout = liveReadoutEl;
  if (!readout || !globe) return;
  const radiusPx = globe.globeRadiusForRect(frameRect, liveFill());
  const rh = readout.offsetHeight || 88;
  let top = globeCenterY - frameRect.top + radiusPx + 14;
  top = Math.min(top, frameRect.height - rh - 12);
  top = Math.max(top, 12);
  // (NaN before the first placement, so compare with <= to place it then too.)
  if (!(Math.abs(top - lastLiveReadoutTop) <= 0.5)) {
    lastLiveReadoutTop = top;
    readout.style.top = `${top}px`;
  }
}
// While the globe is zoomed in it stays inside the stage frame it is docked in:
// #globe-host is clipped to that frame, so a zoomed globe never paints over the
// labels and panels around it while the page scrolls. At the default zoom (or
// zoomed out) there is no clip and the orbits reach past the frame as before.
// The clip also bounds where the globe takes pointer input.
let lastDockRect: DOMRect | null = null;
let lastGlobeClip = "";
let globeHostEl: HTMLElement | null = null;
function clipGlobe(frame: DOMRect | null): void {
  if (!globe) return;
  let clip = "";
  if (frame && globe.zoomedIn() > 0) {
    const q = (v: number) => Math.max(0, Math.round(v * 2) / 2);
    clip = `inset(${q(frame.top)}px ${q(window.innerWidth - frame.right)}px ${q(window.innerHeight - frame.bottom)}px ${q(frame.left)}px)`;
  }
  if (clip === lastGlobeClip) return;
  lastGlobeClip = clip;
  globeHostEl = cachedEl("#globe-host", globeHostEl);
  if (globeHostEl) globeHostEl.style.clipPath = clip;
}

// The zoom and motion controls sit in the top-right corner of the stage frame
// the globe is docked in, below the frame's status bar, and stay on screen
// while the frame does.
const GLOBE_CONTROLS_W = 34;
const GLOBE_CONTROLS_H = 4 * 34 + 3 * 6;
let globeControlsEl: HTMLElement | null = null;
let lastControlsPos = "";
function dockGlobeControls(frame: DOMRect): void {
  globeControlsEl = cachedEl("#globe-zoom", globeControlsEl);
  if (!globeControlsEl) return;
  const x = Math.round(frame.right - GLOBE_CONTROLS_W - 12);
  const y = Math.round(Math.min(Math.max(frame.top + 52, 60), frame.bottom - GLOBE_CONTROLS_H - 12));
  const pos = `${x}:${y}`;
  if (pos === lastControlsPos) return;
  lastControlsPos = pos;
  globeControlsEl.style.left = `${x}px`;
  globeControlsEl.style.top = `${y}px`;
  globeControlsEl.classList.add("docked");
}
// Back to the fixed bottom-right corner of the viewport (the focus view).
function undockGlobeControls(): void {
  if (lastControlsPos === "") return;
  lastControlsPos = "";
  globeControlsEl = cachedEl("#globe-zoom", globeControlsEl);
  if (!globeControlsEl) return;
  globeControlsEl.style.left = "";
  globeControlsEl.style.top = "";
  globeControlsEl.classList.remove("docked");
}

// On the stacked layout the hero globe docks into the part of the hero stage
// above its readout, at about 0.8 of that area's height at the default zoom.
let heroReadoutEl: HTMLElement | null = null;
function heroGlobeArea(frameRect: DOMRect): { rect: DOMRect; fill: number } {
  heroReadoutEl = cachedEl(".hero-stage .stage-readout", heroReadoutEl);
  const top = frameRect.top + 44; // below the stage's status bar
  const bottom = heroReadoutEl ? heroReadoutEl.getBoundingClientRect().top : frameRect.bottom;
  const rect = new DOMRect(frameRect.left, top, frameRect.width, Math.max(40, bottom - top));
  const fill = (0.8 * Math.min(rect.height, rect.width)) / (globe.defaultDiameterFrac() * rect.height);
  return { rect, fill };
}

let lastFramingScrollY = 0;
function applyGlobeFraming() {
  if (!globe) return;
  // While the page is scrolling, unwind any manual +/- zoom back to the default
  // framing distance, so a zoom done in one section doesn't dock "huge" in the next.
  const sy = window.scrollY;
  if (Math.abs(sy - lastFramingScrollY) > 0.5) globe.easeZoomToDefault(0.12);
  lastFramingScrollY = sy;
  // The focus view's panel is the whole viewport: the globe fills it at any
  // scroll position, nothing is clipped, and the controls keep their corner.
  if (document.body.classList.contains("globe-focus")) {
    applyGlobeFrame(null);
    lastDockRect = null;
    clipGlobe(null);
    undockGlobeControls();
    return;
  }
  heroFrameEl = cachedEl(".hero-stage-frame", heroFrameEl);
  liveFrameEl = cachedEl(".live-stage-frame", liveFrameEl);
  const heroFrame = heroFrameEl;
  const liveFrame = liveFrameEl;
  if (!heroFrame || !liveFrame) {
    applyGlobeFrame(null);
    lastDockRect = null;
    clipGlobe(null);
    return;
  }
  const centered = new DOMRect(0, 0, window.innerWidth, window.innerHeight);
  const heroRect = heroFrame.getBoundingClientRect();
  const liveRect = liveFrame.getBoundingClientRect();
  let heroTarget = heroRect;
  let heroFill = HERO_FILL;
  let liveTarget = liveRect;
  if (window.innerWidth <= 900) {
    // Stacked: the hero globe docks above the hero readout, and the live globe
    // centered in its frame with the readout tucked under it.
    ({ rect: heroTarget, fill: heroFill } = heroGlobeArea(heroRect));
    positionLiveReadout(liveRect.top + liveRect.height / 2, liveRect);
  } else {
    // Align the docked globe with the skyplot circle so the two read as a matched
    // left/right pair. The live stage frame is full column height, so its center
    // sits ~140px below the skyplot; reuse the frame's horizontal center + size but
    // recenter vertically on the skyplot canvas. Horizontal already mirrors it.
    skyplotEl = cachedEl("#skyplot", skyplotEl);
    const skyEl = skyplotEl;
    if (skyEl) {
      const s = skyEl.getBoundingClientRect();
      const skyCy = s.top + s.height / 2;
      liveTarget = new DOMRect(liveRect.left, skyCy - liveRect.height / 2, liveRect.width, liveRect.height);
    }
    // Tuck the OBSERVER readout under the docked sphere. Driven by the intended
    // docked rect (liveTarget), not the eased frame, so it stays put as the page scrolls.
    positionLiveReadout(liveTarget.top + liveTarget.height / 2, liveRect);
  }
  const hp = rectCenterProgress(heroTarget);
  const lp = rectCenterProgress(liveTarget);
  // Hero and live stages are far apart on the page, so at most one is near center;
  // the larger progress wins and blends from the centered backdrop into its stage.
  if (lp >= hp) {
    const e = lp * lp * (3 - 2 * lp); // smoothstep ease
    applyGlobeFrame(lerpRect(centered, liveTarget, e), lerp(1, liveFill(), e));
    lastDockRect = liveRect;
  } else {
    const e = hp * hp * (3 - 2 * hp);
    applyGlobeFrame(lerpRect(centered, heroTarget, e), lerp(1, heroFill, e));
    lastDockRect = heroRect;
  }
  clipGlobe(lastDockRect);
  dockGlobeControls(lastDockRect);
}
// The IO observers below only toggle the per-section body classes (which drive
// ancillary CSS: hero copy, zoom controls, hints); the globe rect itself is
// blended every frame by applyGlobeFraming().
function setHeroGlobe(active: boolean) {
  document.body.classList.toggle("globe-hero", active);
  markGlobeFramingDirty();
}
function setLiveGlobe(active: boolean) {
  document.body.classList.toggle("globe-live", active);
  markGlobeFramingDirty();
}

// ---- scroll reveal + globe interaction gating ------------------------------
function setupObservers() {
  // Smooth-scroll for in-page anchor clicks only (nav, scroll-cue, hero CTAs).
  // The global CSS `scroll-behavior: smooth` was removed because Chrome also
  // applies it to trackpad/wheel scrolling, making the page feel like it resists.
  document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]').forEach((a) => {
    a.addEventListener("click", (e) => {
      const id = a.getAttribute("href");
      if (!id || id === "#") return;
      const t = document.querySelector(id);
      if (!t) return;
      e.preventDefault();
      t.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });

  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) if (e.isIntersecting) e.target.classList.add("in");
    },
    { threshold: 0.12 },
  );
  document.querySelectorAll(".section, .footer").forEach((s) => io.observe(s));

  // Hero in view: globe lives in the right stage and is interactive.
  const heroIo = new IntersectionObserver(
    (entries) => {
      for (const e of entries) setHeroGlobe(e.isIntersecting);
    },
    { threshold: 0.4 },
  );
  const heroStage = document.querySelector(".hero-stage-frame");
  if (heroStage) heroIo.observe(heroStage);

  // Make the globe interactive while the live STAGE BOX is in view. Observe the
  // stage frame, NOT the whole #live section: that section is far taller than the
  // viewport, so on short windows its intersection ratio can never reach the
  // threshold and the globe would never become clickable/orbitable. The stage box
  // is viewport-comparable, so the threshold is always reachable.
  const liveStage = document.querySelector(".live-stage-frame");
  const liveIo = new IntersectionObserver(
    (entries) => {
      for (const e of entries) setLiveGlobe(e.isIntersecting);
    },
    { threshold: 0.3 },
  );
  if (liveStage) liveIo.observe(liveStage);

  const skyCanvas = document.querySelector("#skyplot");
  const skyIo = new IntersectionObserver(
    (entries) => {
      skyPanelVisible = entries.some((e) => e.isIntersecting);
      updateSkyLoopState();
    },
    { threshold: 0.01, rootMargin: "120px 0px" },
  );
  if (skyCanvas) skyIo.observe(skyCanvas);

  const trackPanel = document.getElementById("track-cleanup-panel");
  const trackIo = new IntersectionObserver(
    (entries) => {
      trackPanelVisible = entries.some((e) => e.isIntersecting);
      if (trackPanelVisible) {
        renderTrackPanel();
        startTrackLoop();
      } else {
        stopTrackLoop();
      }
    },
    { threshold: 0.01, rootMargin: "120px 0px" },
  );
  if (trackPanel) trackIo.observe(trackPanel);

  window.addEventListener("scroll", markGlobeFramingDirty, { passive: true });
  window.addEventListener("orientationchange", markGlobeFramingDirty, { passive: true });
  window.visualViewport?.addEventListener("resize", markGlobeFramingDirty, { passive: true });
  window.visualViewport?.addEventListener("scroll", markGlobeFramingDirty, { passive: true });

  // Re-frame on resize so the globe re-anchors when the split collapses/reopens
  // (also handled every frame by the render loop, but this keeps it instant).
  window.addEventListener(
    "resize",
    () => {
      markGlobeFramingDirty();
      applyGlobeFraming();
      renderTrackPanel();
      renderRtkPanel();
      if (solveScatterPoints.length) {
        const canvas = document.getElementById("solve-scatter") as HTMLCanvasElement | null;
        if (canvas) drawSolveScatterCanvas(canvas, solveScatterPoints);
      }
    },
    { passive: true },
  );
}

// Pre-fill each Astrodynamics Lab panel the FIRST time it scrolls into view, so
// the user meets a real computed result (populated coverage grid, a conjunction
// hit, a recovered orbit) instead of an idle/empty panel. Lazy by design: one
// IntersectionObserver per panel means nothing computes on page load, matching
// the existing scroll-gated perf posture. Each observer disconnects after the
// first prefill (once-guard); later input changes recompute via the debounced
// handlers in wire(). Set up once the constellation is loaded so `sats` + the worker engine
// are ready and the observer's initial callback can prefill an already-in-view
// panel. The panels' own busy guards (coverageBusy/conjBusy) stop a prefill and
// a control-change recompute from double-firing.
function setupLabPrefill(): void {
  const panels: [string, () => void][] = [
    ["coverage-panel", () => void runCoverage()],
    ["conj-panel", () => void runConjunction()],
    ["iod-panel", () => runIod()],
  ];
  for (const [id, run] of panels) {
    const el = document.getElementById(id);
    if (!el) continue;
    const io = new IntersectionObserver(
      (entries, obs) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          obs.disconnect(); // prefill once per panel
          run();
          break;
        }
      },
      { threshold: 0.2, rootMargin: "120px 0px" },
    );
    io.observe(el);
  }
}

// ---- wiring ----------------------------------------------------------------
function wire() {
  // CORRECTION segmented control: pick the atmosphere model set; the result
  // comes from the per-mask cache.
  document.querySelectorAll<HTMLButtonElement>("#solve-corr .seg-btn").forEach((b) => {
    b.addEventListener("click", () => {
      solveCorrKey = (b.dataset.corr as CorrKey) ?? "none";
      document
        .querySelectorAll<HTMLButtonElement>("#solve-corr .seg-btn")
        .forEach((o) => o.classList.toggle("is-on", o === b));
      runSolve();
    });
  });

  // ELEVATION MASK slider: drives the skyplot (mask ring + "ABOVE MASK" count)
  // and the SPP solve (drops below-mask satellites from both compared fixes).
  // The value label and the sky ring follow the drag; the solve runs once on
  // release (the `change` event, which keyboard steps also fire), and a mask
  // solved before comes from the cache.
  const maskSlider = $("solve-mask") as HTMLInputElement;
  const maskVal = $("mask-val");
  maskDeg = Number(maskSlider.value) || DEFAULT_MASK;
  maskVal.textContent = `${maskDeg}°`;
  maskSlider.addEventListener("input", () => {
    maskDeg = Number(maskSlider.value);
    maskVal.textContent = `${maskDeg}°`;
    // Skyplot: move the amber mask ring now, and recompute the above-mask count
    // from the cached visible set (no re-propagation).
    skyPanel?.setMask(maskDeg);
    ovSky?.setMask(maskDeg);
    if (visible.length) renderVisible(visible);
    if (lastDual && lastDual.raw.elevationMaskDeg !== maskDeg) {
      $("solve-used").textContent = `release to solve at ${maskDeg}° · showing ${lastDual.raw.elevationMaskDeg}°`;
    }
  });
  maskSlider.addEventListener("change", () => {
    maskDeg = Number(maskSlider.value);
    runSolve();
  });

  // Each control changes the view now; mark the frame so it redraws (and
  // re-clips) at once, also in static mode.
  $("gz-in").addEventListener("click", () => {
    globe?.dolly(0.82);
    markGlobeFramingDirty();
  });
  $("gz-out").addEventListener("click", () => {
    globe?.dolly(1.22);
    markGlobeFramingDirty();
  });
  $("gz-reset").addEventListener("click", () => {
    globe?.resetView();
    markGlobeFramingDirty();
  });
  $("gz-motion").addEventListener("click", () => {
    staticMotion = !staticMotion;
    motionChosen = true;
    applyMotion();
  });
  // Follow a change to the reduced-motion setting until the visitor has chosen.
  reducedMotion?.addEventListener?.("change", (e) => {
    if (motionChosen) return;
    staticMotion = e.matches;
    applyMotion();
  });
  applyMotion();
  ($("tec-toggle") as HTMLInputElement).addEventListener("change", (e) =>
    toggleTec((e.target as HTMLInputElement).checked),
  );

  document.querySelectorAll<HTMLButtonElement>(".maximize").forEach((b) => {
    b.addEventListener("click", () => openOverlay(b.dataset.panel!));
  });
  $("overlay-close").addEventListener("click", closeOverlay);
  $("overlay").addEventListener("click", (e) => {
    if (e.target === $("overlay")) closeOverlay();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && overlayPanel) closeOverlay();
  });

  const cross = $("crosshair");
  const host = $("globe-host");
  // The crosshair (and the hidden cursor) is the globe-aiming indicator. It must
  // appear ONLY when the pointer is over a globe stage, not across the whole
  // page (the globe is a full-bleed fixed scene, so listening on it directly lit
  // the crosshair everywhere and hid the cursor over real UI). Gate on the stage
  // rectangles instead.
  const inAnyStage = (x: number, y: number): boolean => {
    // The focus view shows the globe across the whole viewport.
    if (document.body.classList.contains("globe-focus")) return true;
    const stages = document.querySelectorAll<HTMLElement>(".hero-stage-frame, .live-stage-frame");
    for (const s of stages) {
      const r = s.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return true;
    }
    return false;
  };
  // Cursor states: the crosshair over the Earth, where a click drops an
  // observer; a grab hand over the rest of the stage, where a drag still turns
  // the globe; a closed hand while dragging (body.globe-dragging).
  host.addEventListener("pointermove", (e) => {
    const inStage = inAnyStage(e.clientX, e.clientY);
    const onEarth = inStage && !!globe && globe.isOverEarth(e.clientX, e.clientY);
    cross.style.left = e.clientX + "px";
    cross.style.top = e.clientY + "px";
    document.body.classList.toggle("over-globe", onEarth);
    document.body.classList.toggle("over-stage", inStage && !onEarth);
  });
  host.addEventListener("pointerleave", () => document.body.classList.remove("over-globe", "over-stage"));

  // Day-night terminator toggle (constellation panel).
  const termToggle = document.getElementById("term-toggle") as HTMLInputElement | null;
  termToggle?.addEventListener("change", (e) => toggleTerminator((e.target as HTMLInputElement).checked));

  // Coverage heat map. Dragging the elevation-mask slider recomputes live, but
  // debounced (~250 ms) so a drag updates once it settles, not on every pixel;
  // the status line shows "computing…" during the wait. The panel also prefills
  // on scroll-into-view (setupLabPrefill); its busy guard stops a prefill and a
  // drag from double-firing.
  const covMask = $("coverage-mask") as HTMLInputElement;
  const covMaskVal = $("coverage-mask-val");
  const covRecompute = debounce(() => void runCoverage(), 250);
  covMask.addEventListener("input", () => {
    covMaskVal.textContent = `${covMask.value}°`;
    $("coverage-stats").textContent = "computing…";
    covRecompute();
  });

  // Conjunction screen. The primary + window selects are change controls, so a
  // short debounce (~150 ms) is enough; each change reruns the same batched
  // screen and shows a "computing…" line meanwhile. The panel prefills on
  // scroll-into-view (setupLabPrefill).
  const conjRecompute = debounce(() => void runConjunction(), 150);
  const conjChanged = () => {
    const out = $("conj-out");
    out.classList.remove("is-hit");
    out.innerHTML = '<div class="muted">computing…</div>';
    conjRecompute();
  };
  $("conj-a").addEventListener("change", conjChanged);
  $("conj-window").addEventListener("change", conjChanged);

  // Initial orbit determination. The satellite select reruns on change; the
  // sighting-spacing slider recomputes debounced (~250 ms) as it drags. The
  // panel prefills on scroll-into-view (setupLabPrefill).
  const iodStep = $("iod-step") as HTMLInputElement;
  const iodStepVal = $("iod-step-val");
  const iodRecompute = debounce(() => runIod(), 250);
  iodStep.addEventListener("input", () => {
    iodStepVal.textContent = `${iodStep.value} min`;
    iodRecompute();
  });
  $("iod-sat").addEventListener("change", () => runIod());

  $("track-play").addEventListener("click", () => toggleTrackReplay());
  $("track-restart").addEventListener("click", () => {
    stopTrackLoop();
    resetTrackRuntime(false);
  });
  $("rtk-run").addEventListener("click", () => void runRtkPanel());
  ($("track-speed") as HTMLInputElement).addEventListener("input", (e) => {
    const speed = Number((e.target as HTMLInputElement).value) || 24;
    trackState = setTrackReplaySpeed(trackState, speed);
    renderTrackPanel();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopTrackLoop();
    else startTrackLoop();
  });

  buildHeroSwitcher();
  buildInterfaces();
  buildCapabilities();
  buildValidation();
  buildFooterInstall();
  setupObservers();
  setupGuide();
}

window.addEventListener("DOMContentLoaded", () => {
  wire();
  boot()
    .catch((e) => showError("startup failed", e))
    .finally(() => {
      // The solve and the constellation have each settled (ready or failed).
      (window as unknown as { __SIDEREON_READY?: boolean }).__SIDEREON_READY = true;
    });
});
