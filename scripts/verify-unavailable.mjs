// Verify that a panel whose inputs could not load keeps saying so. Two cases
// against a preview build: the track and RTK data files answer 404, and the
// engine's WebAssembly binary answers 404. In each, the track and RTK panels
// must show their failure, and still show it after a window resize, after
// scrolling away and back, and after moving the track speed slider.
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
  { track: /^track unavailable: .*404/, rtk: /^RTK inputs unavailable: .*404/ },
);
await check(
  "engine 404",
  ["**/*.wasm"],
  { track: /^WebAssembly engine unavailable: /, rtk: /^WebAssembly engine unavailable: / },
);
console.log("verify-unavailable: pass");
