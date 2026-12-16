// Verify text size and contrast at an 800 px window and at desktop width.
// Every panel that fills in lazily is scrolled into view first. Then, for
// every rendered text run on the page and every label drawn into a canvas:
//   (a) the font size is at least 11 px, and the nav links and controls are
//       at least 12 px;
//   (b) the text colour reaches WCAG AA contrast (4.5:1, or 3:1 for large
//       text) against the backgrounds it sits on, composited over the page
//       ink. The globe shows through the transparent stages; the check takes
//       the ink as the backdrop there, so it covers the page's own surfaces,
//       not every pixel of the globe behind them.
// Disabled controls are exempt, as WCAG exempts inactive components.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const BASE = process.env.BASE || "http://localhost:4173";
const TEXT_MIN_PX = 11;
const CONTROL_MIN_PX = 12;
const WIDTHS = [800, 1440];

// Record every label drawn into a canvas, with the font and colour it used.
function recordCanvasText() {
  const seen = new Map();
  const original = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
    const canvas = this.canvas;
    const owner = canvas.id || canvas.className || "canvas";
    const key = `${owner}|${this.font}|${String(this.fillStyle)}|${this.globalAlpha}`;
    if (String(text).trim() && !seen.has(key)) {
      seen.set(key, { owner, font: this.font, fill: String(this.fillStyle), alpha: this.globalAlpha, text: String(text), canvas });
    }
    return original.call(this, text, ...rest);
  };
  window.__canvasText = () => Array.from(seen.values());
}

// Runs in the page: list every text run or canvas label that misses a floor.
function audit({ textMin, controlMin }) {
  const INK = [5, 7, 13, 1];
  const probe = document.createElement("span");
  document.body.append(probe);
  const rgba = (value) => {
    probe.style.color = "";
    probe.style.color = value;
    const m = getComputedStyle(probe).color.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0];
    return [m[0], m[1], m[2], m.length > 3 ? m[3] : 1];
  };
  const over = (top, bottom) => {
    const a = top[3];
    return [0, 1, 2].map((i) => top[i] * a + bottom[i] * (1 - a)).concat(1);
  };
  const luminance = ([r, g, b]) => {
    const c = [r, g, b].map((v) => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  // The element's backdrop: its own and its ancestors' background colours,
  // composited over the ink; and the product of their opacities.
  const backdrop = (el) => {
    const layers = [];
    let opacity = 1;
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      opacity *= Number(cs.opacity);
      const bg = rgba(cs.backgroundColor);
      if (bg[3] > 0) layers.push(bg);
    }
    let color = INK;
    for (const layer of layers.reverse()) color = over(layer, color);
    return { color, opacity };
  };
  const name = (el) => {
    const parts = [];
    for (let e = el; e && e !== document.body && parts.length < 3; e = e.parentElement) {
      parts.unshift(e.id ? `#${e.id}` : `${e.tagName.toLowerCase()}${e.classList.length ? "." + [...e.classList].join(".") : ""}`);
      if (e.id) break;
    }
    return parts.join(" > ");
  };
  const controls = "#hud .nav-link, button, select, .seg-btn, .lang-pill, .cap-pill";
  const failures = [];
  let checked = 0;
  let minPx = Infinity;
  let minRatio = Infinity;

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const elements = new Set();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.textContent.trim() && n.parentElement) elements.add(n.parentElement);
  }
  // A select shows its chosen option's text in its own box, in its own font.
  for (const select of document.querySelectorAll("select")) elements.add(select);
  for (const el of elements) {
    if (el === probe || el.closest("script, style, noscript, option, [hidden], [aria-hidden='true'], :disabled")) continue;
    if (!el.getClientRects().length) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility !== "visible") continue;
    const { color: bg, opacity } = backdrop(el);
    if (opacity < 0.05) continue;
    const px = parseFloat(cs.fontSize);
    const weight = Number(cs.fontWeight) || 400;
    const fg = rgba(cs.color);
    const shown = over([fg[0], fg[1], fg[2], fg[3] * opacity], bg);
    const contrast = ratio(shown, bg);
    const large = px >= 24 || (px >= 18.66 && weight >= 700);
    const floor = el.closest(controls) ? controlMin : textMin;
    checked++;
    minPx = Math.min(minPx, px);
    minRatio = Math.min(minRatio, contrast);
    const text = (el instanceof HTMLSelectElement ? el.selectedOptions[0]?.text ?? "" : el.textContent).trim().replace(/\s+/g, " ").slice(0, 40);
    if (px < floor) failures.push(`${name(el)} "${text}": ${px}px < ${floor}px`);
    if (contrast < (large ? 3 : 4.5)) failures.push(`${name(el)} "${text}": contrast ${contrast.toFixed(2)}:1 (${cs.color})`);
  }
  for (const label of window.__canvasText?.() ?? []) {
    if (!label.canvas.isConnected || !label.canvas.getClientRects().length) continue;
    const px = parseFloat(label.font.match(/([\d.]+)px/)?.[1] ?? "0");
    const { color: bg, opacity } = backdrop(label.canvas);
    const fg = rgba(label.fill);
    const contrast = ratio(over([fg[0], fg[1], fg[2], fg[3] * label.alpha * opacity], bg), bg);
    checked++;
    minPx = Math.min(minPx, px);
    minRatio = Math.min(minRatio, contrast);
    if (px < textMin) failures.push(`canvas ${label.owner} "${label.text}": ${px}px < ${textMin}px`);
    if (contrast < 4.5) failures.push(`canvas ${label.owner} "${label.text}": contrast ${contrast.toFixed(2)}:1 (${label.fill})`);
  }
  probe.remove();
  return { checked, minPx, minRatio: Number(minRatio.toFixed(2)), failures };
}

const browser = await chromium.launch();
const results = [];
try {
  for (const width of WIDTHS) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(recordCanvasText);
    await page.goto(BASE, { waitUntil: "load" });
    await page.waitForFunction(() => window.__SIDEREON_READY === true, undefined, { timeout: 30000 });
    // Fill every lazily loaded panel, and give the observer skyplot and the
    // attitude chart their labels.
    for (const id of ["#observer-panel", "#solve-panel", "#tec-panel", "#attitude-panel", "#track-cleanup-panel", "#rtk-panel", "#coverage-panel", "#conj-panel", "#iod-panel", "#interfaces", "#capabilities", "#validation", "#footer"]) {
      await page.locator(id).scrollIntoViewIfNeeded();
      await page.waitForTimeout(250);
    }
    await page.locator('#attitude-chart[data-satellite="G09"]').waitFor({ timeout: 60000 });
    await page.locator("#rtk-run:not([disabled])").click();
    await page.locator("#rtk-status", { hasText: "FIXED" }).waitFor({ timeout: 60000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(500);
    const result = await page.evaluate(audit, { textMin: TEXT_MIN_PX, controlMin: CONTROL_MIN_PX });
    results.push({ width, ...result, errors });
    await page.close();
  }
} finally {
  await browser.close();
}

// One line per distinct miss (same element path and reason), with a count.
for (const r of results) {
  console.log(JSON.stringify({ width: r.width, checked: r.checked, minPx: r.minPx, minRatio: r.minRatio, failures: r.failures.length }));
  const grouped = new Map();
  for (const f of r.failures) {
    const key = f.replace(/ "[^"]*":/, ":");
    grouped.set(key, (grouped.get(key) ?? 0) + 1);
  }
  for (const [key, count] of grouped) console.log(`  ${r.width}px · ${count}x ${key}`);
}
for (const r of results) {
  assert.ok(r.checked > 200, `${r.width}px: only ${r.checked} text runs were checked`);
  assert.deepEqual(r.failures, [], `${r.width}px: text below the size or contrast floor`);
  assert.deepEqual(r.errors, [], `${r.width}px: uncaught page errors`);
}
console.log(`Text size and contrast verified at ${WIDTHS.join(" and ")} px.`);
