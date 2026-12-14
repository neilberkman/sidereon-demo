// Verify that the attitude panel depends only on the ABMF broadcast
// navigation file. Three cases against a preview build: the element-set files
// answer 404; the element-set files are held until the attitude panel has
// drawn; the ABMF observation file answers 404. In each, the panel must draw
// G09, the navigation file must be requested once, and the page must raise no
// uncaught error. The first two cases also check the sub-solar readout and
// the expanded constellation status before a globe exists. In the two 404
// cases the failing file is held while a panel that needs it is expanded, and
// the expanded panel must then state the failure: the skyplot for the element
// sets, the solve (with its mask slider disabled) for the observation file.
// A fourth case holds the element-set refresh manifest: the globe must still
// come up from the element sets, with the footer's retrieval line loading until
// the manifest arrives. The manifest it then serves records a Space-Track
// fallback for Galileo, which the footer and the expanded globe must credit.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const BASE = process.env.BASE || "http://localhost:4173";

const notFound = (route) => route.fulfill({ status: 404, contentType: "text/plain", body: "Not Found" });
const subSolarCoordinates = /^sub-solar \d+\.\d°[NS] \d+\.\d°[EW]$/;

// Scroll to the attitude panel and wait until it has drawn G09 or stated why
// it could not.
async function attitudeResult(page) {
  await page.locator("#attitude-panel").scrollIntoViewIfNeeded();
  await page.waitForFunction(
    () => {
      const status = document.getElementById("attitude-status")?.textContent ?? "";
      return (
        document.getElementById("attitude-chart")?.dataset.satellite === "G09" ||
        (status !== "" && !status.startsWith("Computing") && !status.startsWith("Awaiting"))
      );
    },
    undefined,
    { timeout: 60000 },
  );
  return page.evaluate(() => ({
    status: document.getElementById("attitude-status")?.textContent?.trim() ?? "",
    satellite: document.getElementById("attitude-chart")?.dataset.satellite ?? null,
  }));
}

function assertDrawn(name, attitude) {
  assert.equal(attitude.satellite, "G09", `${name}: attitude panel reads ${JSON.stringify(attitude.status)}`);
  assert.match(attitude.status, /^145 samples, one every 10 min · β /, `${name}: attitude status`);
}

async function setSubSolar(page, on) {
  const toggle = page.locator("#term-toggle");
  if ((await toggle.isChecked()) !== on) await page.locator("label.term-toggle").click();
  assert.equal(await toggle.isChecked(), on);
  return (await page.locator("#term-readout").textContent())?.trim() ?? "";
}

const textOf = async (page, selector) => (await page.locator(selector).textContent())?.trim() ?? "";

const globeReady = (page) =>
  page.evaluate(() => document.getElementById("globe-host")?.classList.contains("ready") ?? false);

async function check(name, routes, body) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
  const pageErrors = [];
  const navRequests = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/data/abmf_nav.rnx") navRequests.push(request.url());
  });
  let seen = {};
  try {
    await routes(page);
    await page.goto(BASE, { waitUntil: "load" });
    seen = await body(page);
    assertDrawn(name, seen.attitude);
    assert.equal(navRequests.length, 1, `${name}: abmf_nav.rnx requests`);
    assert.deepEqual(await page.evaluate(() => window.__sidereonNet.unexpected()), [], `${name}: unexpected requests`);
    assert.deepEqual(pageErrors, [], `${name}: uncaught page errors`);
    console.log(JSON.stringify({ case: name, ...seen }));
  } catch (e) {
    console.log(JSON.stringify({ case: name, ...seen, pageErrors, navRequests: navRequests.length }));
    throw e;
  } finally {
    await browser.close();
  }
}

let failSets = () => {};
const setsFailing = new Promise((resolve) => (failSets = resolve));
await check(
  "element sets 404",
  (page) =>
    page.route("**/data/*.tle", async (route) => {
      await setsFailing;
      await notFound(route).catch(() => {});
    }),
  async (page) => {
    await page.getByRole("button", { name: "Expand skyplot" }).click();
    failSets();
    await page.waitForFunction(() => window.__SIDEREON_READY === true, undefined, { timeout: 30000 });
    const skyObserver = await textOf(page, "#ov-obs-coords");
    assert.match(skyObserver, /^observer unavailable: element sets unavailable: /, "expanded skyplot after the failure");
    await page.locator("#overlay-close").click();
    assert.equal(await globeReady(page), false);
    const subSolarOn = await setSubSolar(page, true);
    assert.match(subSolarOn, subSolarCoordinates, "sub-solar coordinates with element sets unavailable");
    const subSolarOff = await setSubSolar(page, false);
    assert.equal(subSolarOff, "sub-solar point off");
    await page.getByRole("button", { name: "Expand globe view" }).click();
    const globeStatus = (await page.locator(".ov-globe .ov-sub").textContent())?.trim() ?? "";
    assert.equal(globeStatus, "element sets unavailable: no element-set file loaded");
    assert.equal(await page.locator(".ov-globe .ov-prov").isVisible(), false);
    await page.locator("#overlay-close").click();
    return { skyObserver, subSolarOn, subSolarOff, globeStatus, attitude: await attitudeResult(page) };
  },
);
failSets();

let release = () => {};
const held = new Promise((resolve) => (release = resolve));
await check(
  "element sets after the attitude panel",
  (page) =>
    page.route("**/data/*.tle", async (route) => {
      await held;
      await route.continue().catch(() => {});
    }),
  async (page) => {
    const attitude = await attitudeResult(page);
    const globeBeforeRelease = await globeReady(page);
    assert.equal(globeBeforeRelease, false, "the globe exists before the element sets arrived");
    const subSolarOn = await setSubSolar(page, true);
    assert.match(subSolarOn, subSolarCoordinates, "sub-solar coordinates while element sets load");
    const subSolarOff = await setSubSolar(page, false);
    assert.equal(subSolarOff, "sub-solar point off");
    await page.getByRole("button", { name: "Expand globe view" }).click();
    const status = page.locator(".ov-globe .ov-sub");
    const provenance = page.locator(".ov-globe .ov-prov");
    assert.equal((await status.textContent())?.trim(), "Loading element sets…");
    assert.equal(await provenance.isVisible(), false);
    release();
    await page.waitForFunction(() => document.getElementById("globe-host")?.classList.contains("ready"), undefined, {
      timeout: 60000,
    });
    assert.match((await status.textContent())?.trim() ?? "", /^TRACKED · [1-9]\d* OBJECTS$/);
    assert.equal(await provenance.isVisible(), true);
    const subSolarWithGlobe = await setSubSolar(page, true);
    assert.match(subSolarWithGlobe, subSolarCoordinates);
    return { subSolarOn, subSolarOff, attitude, globeBeforeRelease, subSolarWithGlobe };
  },
);
release();

let failObs = () => {};
const obsFailing = new Promise((resolve) => (failObs = resolve));
await check(
  "observation file 404",
  (page) =>
    page.route("**/data/abmf_obs.rnx", async (route) => {
      await obsFailing;
      await notFound(route).catch(() => {});
    }),
  async (page) => {
    await page.getByRole("button", { name: "Expand solve panel" }).click();
    const solveOverlayLoading = await textOf(page, "#ov-solve-results");
    assert.equal(solveOverlayLoading, "Loading the ABMF recording…");
    failObs();
    await page.waitForFunction(() => window.__SIDEREON_READY === true, undefined, { timeout: 30000 });
    const solveOverlay = await textOf(page, "#ov-solve-results");
    assert.match(solveOverlay, /^ABMF recording unavailable: .*abmf_obs\.rnx -> 404/, "expanded solve after the failure");
    const maskDisabled = await page.locator("#solve-mask").isDisabled();
    assert.equal(maskDisabled, true, "mask slider after the recording failed");
    await page.locator("#overlay-close").click();
    const solve = await textOf(page, "#solve-headline");
    assert.match(solve, /abmf_obs\.rnx -> 404/);
    return { solveOverlayLoading, solveOverlay, maskDisabled, solve, attitude: await attitudeResult(page) };
  },
);
failObs();
// CelesTrak refused Galileo in the latest run and the fallback supplied it; the
// last run in which every group was current took all four from CelesTrak.
const MIXED_MANIFEST = {
  refreshedAt: "2026-12-13T08:01:02Z",
  sources: { "gps-ops": "celestrak", galileo: "celestrak", "glo-ops": "celestrak", beidou: "celestrak" },
  fetched: {
    "gps-ops": "2026-12-13T19:59:36Z",
    galileo: "2026-12-13T07:59:10Z",
    "glo-ops": "2026-12-13T20:00:02Z",
    beidou: "2026-12-13T20:00:21Z",
  },
  files: {
    "gps-ops": { source: "celestrak", retrieved: "2026-12-13T19:59:36Z" },
    galileo: { source: "space-track", retrieved: "2026-12-13T20:00:41Z" },
    "glo-ops": { source: "celestrak", retrieved: "2026-12-13T20:00:02Z" },
    beidou: { source: "celestrak", retrieved: "2026-12-13T20:00:21Z" },
  },
};
let releaseManifest = () => {};
const manifestHeld = new Promise((resolve) => (releaseManifest = resolve));
await check(
  "refresh manifest held",
  (page) =>
    page.route("**/data/tle-refresh.json", async (route) => {
      await manifestHeld;
      await route
        .fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(MIXED_MANIFEST) })
        .catch(() => {});
    }),
  async (page) => {
    await page.waitForFunction(() => document.getElementById("globe-host")?.classList.contains("ready"), undefined, {
      timeout: 60000,
    });
    const footBeforeManifest = await textOf(page, "#legend-foot");
    assert.match(footBeforeManifest, /^TLE · SOURCE AND REFRESH TIME LOADING[1-9]\d* RECORDS · EPOCHS /);
    await page.getByRole("button", { name: "Expand globe view" }).click();
    const sourcesBeforeManifest = await textOf(page, "#ov-globe-provenance");
    assert.ok(
      sourcesBeforeManifest.startsWith("Real element sets propagated by the engine's SGP4; their source is still loading. "),
      `expanded globe before the manifest: ${sourcesBeforeManifest}`,
    );
    releaseManifest();
    await page.waitForFunction(
      () => / · REFRESHED \d{4}-\d\d-\d\d \d\d:\d\d UTC/.test(document.getElementById("legend-foot")?.textContent ?? ""),
      undefined,
      { timeout: 30000 },
    );
    const foot = await textOf(page, "#legend-foot");
    assert.match(foot, /^TLE · SOURCE CELESTRAK \+ SPACE-TRACK\.ORG \(18 SDS\) · REFRESHED 2026-12-13 08:01 UTC/);
    const footDetail = (await page.locator("#legend-foot").getAttribute("title")) ?? "";
    assert.match(footDetail, /^Galileo: .*; retrieved 2026-12-13 20:00 UTC from space-track\.org \(18 SDS\)$/m);
    assert.match(footDetail, /^GPS: .*; retrieved 2026-12-13 19:59 UTC from CelesTrak$/m);
    const sources = await textOf(page, "#ov-globe-provenance");
    assert.ok(
      sources.startsWith(
        "Real element sets from CelesTrak for GPS, GLONASS and BeiDou, and space-track.org (18 SDS) for Galileo, propagated by the engine's SGP4. ",
      ),
      `expanded globe after the manifest: ${sources}`,
    );
    await page.locator("#overlay-close").click();
    return { footBeforeManifest, sourcesBeforeManifest, foot, footDetail, sources, attitude: await attitudeResult(page) };
  },
);
releaseManifest();
console.log("verify-attitude-inputs: pass");
