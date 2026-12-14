// Verify that the attitude panel depends only on the ABMF broadcast
// navigation file. Three cases against a preview build: the element-set files
// answer 404; the element-set files are held until the attitude panel has
// drawn; the ABMF observation file answers 404. In each, the panel must draw
// G09, the navigation file must be requested once, and the page must raise no
// uncaught error. The first two cases also check the sub-solar readout and
// the expanded constellation status before a globe exists.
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

await check(
  "element sets 404",
  (page) => page.route("**/data/*.tle", notFound),
  async (page) => {
    await page.waitForFunction(() => window.__SIDEREON_READY === true, undefined, { timeout: 30000 });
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
    return { subSolarOn, subSolarOff, globeStatus, attitude: await attitudeResult(page) };
  },
);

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

await check(
  "observation file 404",
  (page) => page.route("**/data/abmf_obs.rnx", notFound),
  async (page) => {
    await page.waitForFunction(() => window.__SIDEREON_READY === true, undefined, { timeout: 30000 });
    const solve = (await page.locator("#solve-headline").textContent())?.trim() ?? "";
    assert.match(solve, /abmf_obs\.rnx -> 404/);
    return { solve, attitude: await attitudeResult(page) };
  },
);
console.log("verify-attitude-inputs: pass");
