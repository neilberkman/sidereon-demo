// Verify the guide against a preview build, at an 800 px window and at desktop
// width:
//   (a) nothing of it shows until asked for: the dialog is closed on load;
//   (b) the bar's GUIDE button opens it from the keyboard, with focus inside,
//       and Escape closes it and returns focus to the button;
//   (c) it holds the quick start, an entry for every plot and the terms the
//       page uses, including SPP, RTK, GNSS, SP3, RINEX, RTCM and TEC;
//   (d) a plot's "?" button opens it at that plot's entry;
//   (e) a quick-start step closes it and brings its part of the page into view;
//   (f) acronyms in the hero copy carry their expansion as a tooltip.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const BASE = process.env.BASE || "http://localhost:4173";
const OUT = "screenshots";
mkdirSync(OUT, { recursive: true });
const REQUIRED = ["spp", "rtk", "gnss", "sp3", "rinex", "rtcm", "tec", "ionex", "sgp4", "tle", "igs", "abmf", "wasm"];

const browser = await chromium.launch();
try {
  for (const width of [800, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(BASE, { waitUntil: "load" });
    await page.waitForFunction(() => window.__SIDEREON_READY === true, undefined, { timeout: 30000 });
    const dialog = page.locator("#guide");

    // (a) closed until asked for.
    assert.equal(await dialog.evaluate((d) => d.open), false);
    assert.ok(await page.locator("#guide-body").isHidden());

    // (b) open from the bar by keyboard; Escape returns focus.
    const opener = page.getByRole("button", { name: "Guide: quick start, plots and terms" });
    assert.ok(await opener.isVisible(), `${width}px: the GUIDE button is not in the bar`);
    await opener.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.getElementById("guide").open);
    assert.ok(await page.evaluate(() => document.getElementById("guide").contains(document.activeElement)));
    assert.equal(await page.getByRole("dialog", { name: "GUIDE · QUICK START, PLOTS AND TERMS" }).count(), 1);

    // (c) the quick start, every plot and the terms.
    assert.equal(await page.locator("#guide .guide-steps li").count(), 4);
    for (const id of ["globe", "skyplot", "solve", "tec", "coverage", "attitude", "track", "rtk"]) {
      assert.equal(await page.locator(`#plot-${id}`).count(), 1, `no entry for the ${id} plot`);
    }
    for (const term of REQUIRED) {
      const entry = page.locator(`#term-${term}`);
      assert.equal(await entry.count(), 1, `no glossary entry for ${term}`);
      assert.ok((await entry.locator("xpath=following-sibling::dd[1]").innerText()).length > 20);
    }
    const sizes = await page.locator("#guide-body dd, #guide-body dt, #guide-body li").evaluateAll((els) => els.map((el) => parseFloat(getComputedStyle(el).fontSize)));
    assert.ok(Math.min(...sizes) >= 12, `${width}px: guide text below 12 px`);
    await page.screenshot({ path: `${OUT}/guide-${width}.png` });
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("guide").open);
    assert.equal(await page.evaluate(() => document.activeElement?.id), "guide-open");

    // (d) a plot's "?" opens the guide at that plot.
    await page.locator("#observer-panel").scrollIntoViewIfNeeded();
    const explain = page.getByRole("button", { name: "How to read the skyplot" });
    await explain.click();
    await page.waitForFunction(() => document.getElementById("guide").open);
    assert.equal(await page.evaluate(() => document.activeElement?.id), "plot-skyplot");
    const inView = await page.evaluate(() => {
      const body = document.getElementById("guide-body").getBoundingClientRect();
      const entry = document.getElementById("plot-skyplot").getBoundingClientRect();
      return entry.top >= body.top - 1 && entry.bottom <= body.bottom + 1;
    });
    assert.ok(inView, `${width}px: the skyplot entry is not in view`);
    assert.match(await page.locator("#plot-skyplot + dd").innerText(), /centre is straight up, the rim is the horizon/);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("guide").open);
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.guide), "plot-skyplot");
    const explainButtons = await page.locator("button.explain").evaluateAll((els) => els.map((b) => b.getAttribute("aria-label")));
    assert.equal(explainButtons.length, 8);
    assert.ok(explainButtons.every((label) => /^How to read the /.test(label)));

    // (e) a quick-start step goes to its part of the page.
    await opener.click();
    await page.waitForFunction(() => document.getElementById("guide").open);
    await page.locator(".guide-step", { hasText: "Run RTK" }).click();
    await page.waitForFunction(() => !document.getElementById("guide").open);
    await page.waitForFunction(() => {
      const r = document.getElementById("rtk-panel").getBoundingClientRect();
      return r.top >= 0 && r.top < window.innerHeight / 2;
    });

    // (f) acronym tooltips in the hero copy.
    const tips = await page.locator(".hero-sub abbr[title]").evaluateAll((els) => Object.fromEntries(els.map((a) => [a.textContent, a.title])));
    assert.equal(tips.SPP, "Single point positioning");
    assert.equal(tips.RINEX, "Receiver Independent Exchange format");
    assert.ok(Object.keys(tips).length >= 5, `hero tooltips: ${JSON.stringify(tips)}`);

    assert.deepEqual(errors, [], `${width}px: page errors`);
    console.log(`${width}px: guide verified; hero tooltips ${Object.keys(tips).join(", ")}`);
    await page.close();
  }
} finally {
  await browser.close();
}
console.log("Guide, quick start, glossary and plot explanations verified at 800 and 1440 px.");
