// Verify that a panel whose inputs could not load keeps saying so. Two cases
// against a preview build: the track and RTK data files answer 404, and the
// engine's WebAssembly binary answers 404. In each, the track and RTK panels
// must show their failure, and still show it after a window resize, after
// scrolling away and back, and after moving the track speed slider. The
// page-wide error banner must stay hidden when only those data files fail, and
// state the engine failure when the engine does not start.
// Then the TEC panel, expanded while its IONEX file is held: the expanded view
// must show the map once the file arrives, and the failure if it answers 404,
// with the page-wide banner hidden in both.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const BASE = process.env.BASE || "http://localhost:4173";

const notFound = (route) => route.fulfill({ status: 404, contentType: "text/plain", body: "Not Found" });

const texts = (page) =>
  page.evaluate(() => ({
    track: document.getElementById("track-progress")?.textContent?.trim() ?? "",
    rtk: document.getElementById("rtk-baseline")?.textContent?.trim() ?? "",
    trackPill: document.getElementById("track-net-pill")?.textContent?.trim() ?? "",
    rtkPill: document.getElementById("rtk-net-pill")?.textContent?.trim() ?? "",
    banner: document.getElementById("err-toast")?.hidden ? "" : document.getElementById("err-toast")?.textContent ?? "",
  }));

async function check(name, block, expected) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const seen = {};
  try {
    for (const pattern of block) await page.route(pattern, notFound);
    await page.goto(BASE, { waitUntil: "load" });
    await page.waitForFunction(() => window.__SIDEREON_READY === true, { timeout: 30000 });
    await page.locator("#track-cleanup-panel").scrollIntoViewIfNeeded();
    await page.locator("#rtk-panel").scrollIntoViewIfNeeded();
    await page.waitForFunction(
      () => ["track-net-pill", "rtk-net-pill"].every((id) => document.getElementById(id)?.textContent === "UNAVAILABLE"),
      { timeout: 30000 },
    );
    seen["after failure"] = await texts(page);

    await page.setViewportSize({ width: 1200, height: 900 });
    await page.waitForTimeout(300);
    seen["after resize"] = await texts(page);

    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
    await page.locator("#track-cleanup-panel").scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    seen["after scroll back"] = await texts(page);

    await page.locator("#track-speed").evaluate((el) => {
      el.value = "48";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    seen["after speed slider"] = await texts(page);

    for (const [step, t] of Object.entries(seen)) {
      assert.match(t.track, expected.track, `${name}, ${step}: track panel reads ${JSON.stringify(t.track)}`);
      assert.match(t.rtk, expected.rtk, `${name}, ${step}: RTK panel reads ${JSON.stringify(t.rtk)}`);
      assert.equal(t.trackPill, "UNAVAILABLE", `${name}, ${step}: track pill`);
      assert.equal(t.rtkPill, "UNAVAILABLE", `${name}, ${step}: RTK pill`);
      if (expected.banner === "") assert.equal(t.banner, "", `${name}, ${step}: page-wide banner`);
      else assert.match(t.banner, expected.banner, `${name}, ${step}: page-wide banner`);
    }
    console.log(JSON.stringify({ case: name, ...seen }));
  } catch (e) {
    console.log(JSON.stringify({ case: name, ...seen }));
    throw e;
  } finally {
    await browser.close();
  }
}

await check(
  "data files 404",
  ["**/data/track-cleanup-gsdc-mtv.json", "**/data/rtk/**"],
  { track: /^track unavailable: .*404/, rtk: /^RTK inputs unavailable: .*404/, banner: "" },
);
await check(
  "engine 404",
  ["**/*.wasm"],
  {
    track: /^WebAssembly engine unavailable: /,
    rtk: /^WebAssembly engine unavailable: /,
    banner: /^⚠ engine failed to start: /,
  },
);

// Buttons whose panel inputs are still loading stay disabled, so an early click is not lost:
// hold the RTK and track files with both panels in view, then release them and run RTK.
async function checkButtonsWaitForInputs(name) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  let release = () => {};
  const held = new Promise((resolve) => (release = resolve));
  const seen = {};
  try {
    for (const pattern of ["**/data/rtk/**", "**/data/track-cleanup-gsdc-mtv.json"]) {
      await page.route(pattern, async (route) => {
        await held;
        await route.continue().catch(() => {});
      });
    }
    await page.goto(BASE, { waitUntil: "load" });
    await page.waitForFunction(() => window.__SIDEREON_READY === true, undefined, { timeout: 30000 });
    await page.locator("#track-cleanup-panel").scrollIntoViewIfNeeded();
    await page.locator("#rtk-panel").scrollIntoViewIfNeeded();
    seen.whileHeld = await page.evaluate(() =>
      ["rtk-run", "track-play", "track-restart"].map((id) => document.getElementById(id)?.disabled),
    );
    release();
    await page.waitForFunction(
      () => !document.getElementById("rtk-run")?.disabled && !document.getElementById("track-play")?.disabled,
      undefined,
      { timeout: 60000 },
    );
    await page.locator("#rtk-run").click();
    await page.waitForFunction(() => document.getElementById("rtk-status")?.textContent?.trim() !== "IDLE", undefined, {
      timeout: 10000,
    });
    seen.afterClick = (await page.locator("#rtk-status").textContent())?.trim() ?? "";
    assert.deepEqual(seen.whileHeld, [true, true, true], `${name}: buttons while the inputs load`);
    console.log(JSON.stringify({ case: name, ...seen }));
  } catch (e) {
    console.log(JSON.stringify({ case: name, ...seen }));
    throw e;
  } finally {
    release();
    await browser.close();
  }
}

await checkButtonsWaitForInputs("rtk and track buttons wait for their inputs");

async function checkTecOverlay(name, answer, expected) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  let release = () => {};
  const held = new Promise((resolve) => (release = resolve));
  const seen = {};
  try {
    await page.route("**/data/global.ionex", async (route) => {
      await held;
      await answer(route).catch(() => {});
    });
    await page.goto(BASE, { waitUntil: "load" });
    await page.waitForFunction(() => window.__SIDEREON_READY === true, undefined, { timeout: 30000 });
    await page.locator("#tec-panel").scrollIntoViewIfNeeded();
    await page.getByRole("button", { name: "Expand TEC map" }).click();
    seen.loading = (await page.locator("#ov-tec-stats").textContent())?.trim() ?? "";
    release();
    await page.waitForFunction(
      () => /ready|unavailable/.test(document.getElementById("tec-stats")?.textContent ?? ""),
      undefined,
      { timeout: 60000 },
    );
    seen.inline = (await page.locator("#tec-stats").textContent())?.trim() ?? "";
    seen.expanded = (await page.locator("#ov-tec-stats").textContent())?.trim() ?? "";
    seen.banner = await page.evaluate(() =>
      document.getElementById("err-toast")?.hidden ? "" : document.getElementById("err-toast")?.textContent ?? "",
    );
    assert.equal(seen.loading, "Loading the IONEX map…", `${name}: expanded TEC while the file loads`);
    assert.match(seen.expanded, expected, `${name}: expanded TEC after the file settled`);
    assert.equal(seen.banner, "", `${name}: page-wide banner`);
    console.log(JSON.stringify({ case: name, ...seen }));
  } catch (e) {
    console.log(JSON.stringify({ case: name, ...seen }));
    throw e;
  } finally {
    release();
    await browser.close();
  }
}

await checkTecOverlay("IONEX arrives", (route) => route.continue(), /^\d+\.\d–\d+\.\d TECU\d{4}-\d\d-\d\d \d\d:\d\dZ$/);
await checkTecOverlay("IONEX 404", notFound, /^IONEX data unavailable: fetch \/data\/global\.ionex -> 404/);
console.log("verify-unavailable: pass");
