// Verify the RTK panel through the built browser application and bundled WASM.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";

const BASE = process.env.BASE || "http://127.0.0.1:4173";
const OUT = "screenshots";
mkdirSync(OUT, { recursive: true });

const browserErrors = [];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
page.on("console", (message) => {
  if (message.type() === "error") browserErrors.push(`console: ${message.text()}`);
});
page.on("pageerror", (error) => browserErrors.push(`pageerror: ${error.message}`));
const failedRequests = [];
page.on("requestfailed", (request) => failedRequests.push(`${request.url()} ${request.failure()?.errorText ?? ""}`));
page.on("response", (response) => {
  if (response.status() >= 400) failedRequests.push(`${response.url()} HTTP ${response.status()}`);
});

try {
  await page.goto(BASE, { waitUntil: "load" });
  await page.waitForFunction(() => window.__SIDEREON_READY === true, { timeout: 30_000 });
  await page.locator("#rtk-panel").scrollIntoViewIfNeeded();
  await page.locator("#rtk-run").click();
  try {
    await page.locator("#rtk-status").filter({ hasText: /^FIXED$/ }).waitFor({ timeout: 120_000 });
  } catch (error) {
    // Record what the panel showed, so a timeout says why the run never fixed.
    const state = await page.evaluate(() => ({
      status: document.querySelector("#rtk-status")?.textContent?.trim(),
      error: document.querySelector("#rtk-error")?.textContent?.trim(),
      panel: document.querySelector("#rtk-panel")?.innerText?.slice(0, 600),
    }));
    await page.locator("#rtk-panel").screenshot({ path: `${OUT}/rtk-timeout.png` }).catch(() => {});
    console.error(JSON.stringify({ timeout: true, state, browserErrors, failedRequests }, null, 2));
    throw error;
  }

  const status = (await page.locator("#rtk-status").textContent())?.trim();
  const errorText = (await page.locator("#rtk-error").textContent())?.trim() || "";
  const ratioText = (await page.locator("#rtk-ratio").textContent())?.trim() || "";
  const net = (await page.locator("#rtk-net-pill").textContent())?.trim();
  const fixed = errorText.match(/^([0-9.]+) (nm|µm|mm|m) fixed\b/);
  assert.ok(fixed, `could not parse fixed error: ${JSON.stringify(errorText)}`);
  const scaleM = { nm: 1e-9, "µm": 1e-6, mm: 1e-3, m: 1 }[fixed[2]];
  const fixedErrorM = Number(fixed[1]) * scaleM;

  assert.equal(status, "FIXED");
  assert.ok(Number.isFinite(fixedErrorM), `invalid fixed error: ${fixedErrorM}`);
  assert.ok(fixedErrorM < 0.006, `fixed error ${fixedErrorM} m is not below 6 mm`);
  assert.match(ratioText, /\bWL 8$/);
  assert.equal(net, "COMPUTED IN THIS TAB");
  assert.deepEqual(browserErrors, []);

  await page.locator("#rtk-panel").screenshot({ path: `${OUT}/rtk-fixed.png` });
  writeFileSync(
    `${OUT}/rtk-browser-evidence.json`,
    `${JSON.stringify({ status, errorText, fixedErrorM, ratioText, net, browserErrors }, null, 2)}\n`,
  );
  console.log(JSON.stringify({ status, errorText, fixedErrorM, ratioText, net, browserErrors }));
} finally {
  await browser.close();
}
