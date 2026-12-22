import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const base = process.env.BASE;
assert.ok(base, "Set BASE to the site URL.");
const out = process.env.ATTITUDE_SCREEN_DIR || "screenshots";
mkdirSync(out, { recursive: true });

// The attitude chart and its progress line, read in one task so the two agree.
// `band` is the MODE band's middle pixel row, with the plot's left and right
// edges in canvas pixels, as drawChart lays them out.
function readChart(canvas) {
  const box = canvas.getBoundingClientRect();
  const scale = canvas.width / box.width;
  const top = 25;
  const bottom = box.height - 27;
  const row = Math.round((top + (bottom - top) * 0.64 + 13) * scale);
  const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
  const bar = document.getElementById("attitude-progress-bar");
  return {
    visible: document.getElementById("attitude-progress").checkVisibility(),
    max: bar.max,
    value: bar.value,
    text: document.getElementById("attitude-progress-text").textContent,
    status: document.getElementById("attitude-status").textContent,
    drawn: pixels.some((value, i) => i % 4 === 3 && value > 0),
    band: {
      scale,
      left: 48 * scale,
      right: (box.width - 20) * scale,
      row: Array.from(pixels.subarray(row * canvas.width * 4, (row + 1) * canvas.width * 4)),
    },
  };
}

// The MODE band's colour at each of `seconds` (past 00:00 UTC), and how many of
// its pixels more than 2 px after `after` seconds carry a mode colour.
const NOMINAL = "#597e87";
const SHADOW = "#e789a8";
const MODE_COLOURS = new Set([NOMINAL, "#ffbd66", "#a7a8ff", SHADOW, "#9bd678", "#d8a181"]);
function modeBand({ scale, left, right, row }, seconds, after) {
  const column = (second) => left + (second / 86400) * (right - left);
  const colour = (c) => {
    const i = c * 4;
    if (row[i + 3] === 0) return "none";
    return `#${[0, 1, 2].map((k) => row[i + k].toString(16).padStart(2, "0")).join("")}`;
  };
  let painted = 0;
  if (after !== undefined) {
    for (let c = Math.ceil(column(after) + 2 * scale); c < Math.floor(right); c++) {
      if (MODE_COLOURS.has(colour(c))) painted++;
    }
  }
  return { at: seconds.map((second) => colour(Math.floor(column(second)))), painted };
}
const utcSeconds = (text) => {
  const [, hh, mm] = text.match(/(\d\d):(\d\d) UTC$/) ?? [];
  return Number(hh) * 3600 + Number(mm) * 60;
};

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
  const errors = [];
  const requests = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(base, { waitUntil: "load" });
  await page.waitForFunction(() => window.__SIDEREON_READY === true, undefined, { timeout: 30000 });
  page.on("request", (request) => requests.push(request.url()));
  await page.waitForFunction(() => document.getElementById("globe-host").classList.contains("ready"));

  const panel = page.locator("#attitude-panel");
  const select = page.locator("#attitude-satellite");
  const chart = page.locator("#attitude-chart");
  const overlay = page.locator("#overlay");
  const rows = overlay.locator("tbody tr");
  const expand = panel.getByRole("button", { name: "Expand GNSS attitude" });
  await panel.scrollIntoViewIfNeeded();

  // While G09's day computes, the panel says what the engine is doing, shows
  // how many of the day's epochs are done, and draws the epochs it has.
  const progress = page.locator("#attitude-progress");
  // The page is read in the frame that first shows progress: G09's day can end
  // before a second call from here reaches it.
  const midway = await (await page.waitForFunction(
    `document.getElementById("attitude-progress-bar").value >= 8 && (${readChart})(document.getElementById("attitude-chart"))`,
    undefined,
    { timeout: 60000 },
  )).jsonValue();
  assert.equal(midway.max, 145);
  assert.ok(midway.value > 0 && midway.value < 145, `progress ${midway.value} of 145`);
  assert.match(midway.text, /^Evaluating the BLOCK IIF yaw law · epoch \d+ of 145 · \d\d:\d\d UTC$/);
  assert.equal(midway.status, "Computing G09 attitude…");
  assert.ok(midway.drawn, "the epochs computed so far are drawn");
  assert.ok(midway.visible);
  // The MODE band covers the epochs computed so far and stops at the last one:
  // no mode is shown for the rest of the day.
  const last = utcSeconds(midway.text);
  assert.ok(last < 18 * 3600, `G09 reached ${midway.text} before the check`);
  const partialBand = modeBand(midway.band, [last / 2, 20 * 3600, 23.5 * 3600], last);
  assert.deepEqual(partialBand.at, [NOMINAL, "none", "none"], `band at ${midway.text}`);
  assert.equal(partialBand.painted, 0, `band painted past ${midway.text}`);

  // Picking another satellite stops G09's day. G11's law has no turns to solve,
  // so its day takes well under a second once it has the worker to itself; it
  // would wait several seconds behind the rest of G09's day if G09 went on.
  const switched = Date.now();
  await select.selectOption("G11");
  await page.locator('#attitude-chart[data-satellite="G11"]').waitFor({ timeout: 60000 });
  const g11Ms = Date.now() - switched;
  assert.ok(g11Ms < 5000, `G11 drew after ${g11Ms} ms`);
  assert.ok(await progress.isHidden());
  // G09 was stopped, not finished in the background: picking it again starts over.
  await select.selectOption("G09");
  assert.ok(await progress.isVisible(), "G09 computes again");
  await page.locator('#attitude-chart[data-satellite="G09"]').waitFor({ timeout: 60000 });
  assert.ok(await progress.isHidden());
  assert.equal(await select.inputValue(), "G09");
  assert.match(await page.locator("#attitude-legend").innerText(), /Nominal yaw.*Sun elevation β.*Shadow/s);
  assert.ok(await chart.evaluate((canvas) => {
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    return pixels.some((value, i) => i % 4 === 3 && value > 0);
  }));
  // The finished day's band runs to 24:00, with the evening shadow pass.
  const finished = modeBand((await chart.evaluate(readChart)).band, [3 * 3600, 19.5 * 3600, 23.5 * 3600, 23 * 3600 + 50 * 60]);
  assert.deepEqual(finished.at, [NOMINAL, SHADOW, NOMINAL, NOMINAL]);
  await panel.screenshot({ path: join(out, "attitude.png") });

  await expand.click();
  await overlay.waitFor({ state: "visible" });
  await overlay.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
  assert.equal(await overlay.evaluate((element) => getComputedStyle(element).opacity), "1");
  const { backgroundColor, opacity } = await overlay.locator(".overlay-card").evaluate((card) => {
    const style = getComputedStyle(card);
    return { backgroundColor: style.backgroundColor, opacity: style.opacity };
  });
  assert.equal(opacity, "1");
  assert.match(backgroundColor, /^rgb\(/, `Expected an opaque dialog background, got ${backgroundColor}`);
  assert.equal(await rows.count(), 145);
  assert.equal(await rows.first().locator("td").first().innerText(), "00:00");
  assert.equal(await rows.last().locator("td").first().innerText(), "24:00");
  const shadow = rows.filter({ hasText: "Shadow" }).first();
  assert.deepEqual(await shadow.locator("td").allTextContents(), [
    "07:20", "835557669.184", "-114.4154", "-118.6304", "9.2852", "Shadow",
  ]);
  await overlay.screenshot({ path: join(out, "attitude-maximized.png") });

  await select.selectOption("G11");
  await overlay.locator('#attitude-chart[data-satellite="G11"]').waitFor({ timeout: 60000 });
  assert.deepEqual(await rows.first().locator("td").allTextContents(), [
    "00:00", "835531269.184", "26.7999", "26.7999", "-24.9257", "Nominal",
  ]);
  await page.keyboard.press("Escape");
  await overlay.waitFor({ state: "hidden" });
  assert.equal(await panel.locator("#attitude-satellite").inputValue(), "G11");
  assert.equal(await page.locator("#net-pill").innerText(), "COMPUTED IN THIS TAB");
  // Panels near the attitude panel may load their own data files as they come
  // into view, and text first drawn there may load a web font; anything else,
  // or a repeated data file, is unexpected.
  const pageAsset = (url) => /^\/data\/|\.woff2?$/.test(new URL(url).pathname);
  assert.deepEqual(requests.filter((url) => !pageAsset(url)), []);
  assert.deepEqual(await page.evaluate(() => window.__sidereonNet.unexpected()), []);
  assert.deepEqual(errors, []);
  console.log(`GPS attitude verified for G09 and G11, computed in this tab; G11 drew ${g11Ms} ms after G09 was stopped.`);

  // The navigation file fails to load: the panel states the failure with a
  // retry button, and the retry requests the file once more and draws G09.
  const failing = await browser.newPage({ viewport: { width: 800, height: 900 }, reducedMotion: "reduce" });
  const failingErrors = [];
  failing.on("pageerror", (error) => failingErrors.push(error.message));
  let navRequests = 0;
  let navFails = true;
  await failing.route("**/data/abmf_nav.rnx", (route) => {
    navRequests++;
    return navFails ? route.fulfill({ status: 404, contentType: "text/plain", body: "Not Found" }) : route.continue();
  });
  await failing.goto(base, { waitUntil: "load" });
  await failing.waitForFunction(() => window.__SIDEREON_READY === true, undefined, { timeout: 30000 });
  await failing.locator("#attitude-panel").scrollIntoViewIfNeeded();
  const retry = failing.getByRole("button", { name: "Retry" });
  await retry.waitFor({ state: "visible", timeout: 60000 });
  const failed = await failing.locator("#attitude-status").evaluate((el) => ({ text: el.textContent, error: el.classList.contains("is-error") }));
  assert.match(failed.text, /^ABMF broadcast navigation unavailable: .*404/);
  assert.ok(failed.error, "the status is styled as an error");
  assert.ok(await failing.locator("#attitude-progress").isHidden());
  await failing.locator("#attitude-panel").screenshot({ path: join(out, "attitude-error.png") });
  navFails = false;
  await retry.focus();
  await failing.keyboard.press("Enter");
  await failing.locator('#attitude-chart[data-satellite="G09"]').waitFor({ timeout: 60000 });
  assert.ok(await retry.isHidden());
  assert.equal(await failing.locator("#attitude-status.is-error").count(), 0);
  assert.equal(await failing.evaluate(() => document.activeElement?.id), "attitude-satellite");
  assert.equal(navRequests, 2);
  assert.deepEqual(await failing.evaluate(() => window.__sidereonNet.unexpected()), []);
  assert.deepEqual(failingErrors, []);
  console.log("GPS attitude load failure stated with a retry; the retry drew G09.");
} finally {
  await browser.close();
}
