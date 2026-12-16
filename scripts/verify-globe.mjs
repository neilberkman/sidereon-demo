// Verify the globe's containment, controls and motion against a preview build,
// at an 800 px window and at desktop width:
//   (a) zoomed in, the globe is clipped to the live stage frame, at every step
//       of a scroll while it stays zoomed: the clip matches the frame, and a
//       point just outside the frame does not reach the globe; reset removes
//       the clip;
//   (b) the zoom and motion controls sit inside the stage frame;
//   (c) cursor states: a crosshair over the Earth, a grab hand over the rest of
//       the stage, a closed hand while dragging;
//   (d) the static toggle, pressed from the keyboard, stops the rotation, the
//       pulsing dots and the skyplot sweep, and the globe then redraws less
//       often and the main thread does less work; pressing it again resumes
//       the rotation. A visitor who prefers reduced motion starts static;
//   (e) the hero shows the observer you picked apart from the ABMF station the
//       hero solve uses, and follows a new observer;
//   (f) the focus view ("Expand globe view"), opened from the constellation
//       panel: keyboard focus moves into its card, the controls are on screen
//       and on top, and zoomed in, the globe still fills the window, unclipped,
//       and takes input across it; closing it returns keyboard focus.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const BASE = process.env.BASE || "http://localhost:4173";
const OUT = "screenshots";
mkdirSync(OUT, { recursive: true });

const state = (page) => page.evaluate(() => window.__sidereonGlobe.state());
const rect = (page, selector) =>
  page.locator(selector).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  });
const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;

async function open(browser, width, options = {}) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, ...options });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(BASE, { waitUntil: "load" });
  await page.waitForFunction(() => window.__SIDEREON_READY === true, undefined, { timeout: 30000 });
  await page.waitForFunction(() => document.getElementById("globe-host").classList.contains("ready"));
  return { page, errors };
}

// Center the live stage frame in the window, as a visitor reading it would.
async function centerLiveStage(page) {
  await page.locator(".live-stage-frame").scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const r = document.querySelector(".live-stage-frame").getBoundingClientRect();
    window.scrollBy(0, r.top + r.height / 2 - window.innerHeight / 2);
  });
  await page.waitForFunction(() => document.body.classList.contains("globe-live"));
  await page.waitForTimeout(600);
}

// The clip on #globe-host, as edges in window coordinates, or null for none.
const clipEdges = (page) =>
  page.evaluate(() => {
    const clip = getComputedStyle(document.getElementById("globe-host")).clipPath;
    const m = clip.match(/^inset\(([\d.]+)px ([\d.]+)px ([\d.]+)px ([\d.]+)px\)$/);
    if (!m) return clip === "none" ? null : { unparsed: clip };
    const [top, right, bottom, left] = m.slice(1).map(Number);
    return { top, left, right: window.innerWidth - right, bottom: window.innerHeight - bottom };
  });

function assertClippedTo(width, clip, frame, label) {
  assert.ok(clip && !clip.unparsed, `${width}px ${label}: globe not clipped (${JSON.stringify(clip)})`);
  assert.ok(near(clip.left, Math.max(0, frame.left)) && near(clip.right, frame.right), `${width}px ${label}: clip ${JSON.stringify(clip)} vs frame ${JSON.stringify(frame)}`);
  assert.ok(near(clip.top, Math.max(0, frame.top)) && near(clip.bottom, Math.min(900, frame.bottom)), `${width}px ${label}: clip ${JSON.stringify(clip)} vs frame ${JSON.stringify(frame)}`);
}

// Main-thread busy time over a window, from the DevTools performance metrics.
async function busyMs(page, ms) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const read = async () => {
    const { metrics } = await cdp.send("Performance.getMetrics");
    return metrics.find((m) => m.name === "TaskDuration").value * 1000;
  };
  const frames0 = (await state(page)).frames;
  const before = await read();
  await page.waitForTimeout(ms);
  const after = await read();
  const frames = (await state(page)).frames - frames0;
  await cdp.detach();
  return { busy: after - before, fps: (frames * 1000) / ms };
}

const browser = await chromium.launch();
const report = {};
try {
  for (const width of [800, 1440]) {
    const { page, errors } = await open(browser, width);
    const r = (report[width] = {});

    // (e) the hero: the ABMF station and your observer, marked apart.
    await page.locator("#hero-observer-coords", { hasText: "37.775° N" }).waitFor();
    assert.match(await page.locator("#hero-readout .hr-label").innerText(), /^STATION ABMF, GUADELOUPE · SPP SOLVE/);
    assert.match(await page.locator("#hero-readout .hr-coord").first().innerText(), /^16\.\d+° N$/);
    assert.equal(await page.locator(".hero-stage .hr-observer .mark-observer").count(), 1);
    assert.equal(await page.locator("#hero-readout .hr-label .mark-station").count(), 1);
    const observerColor = await page.locator(".hero-stage .hr-observer").evaluate((el) => getComputedStyle(el).color);
    const stationColor = await page.locator("#hero-readout .hr-label .mark-station").evaluate((el) => getComputedStyle(el).backgroundColor);
    assert.notEqual(observerColor, stationColor);

    await centerLiveStage(page);
    const frame = await rect(page, ".live-stage-frame");

    // (b) the controls sit inside the live stage frame.
    const controls = await rect(page, "#globe-zoom");
    assert.ok(controls.left >= frame.left && controls.right <= frame.right, `${width}px: controls ${JSON.stringify(controls)} outside frame ${JSON.stringify(frame)}`);
    assert.ok(controls.top >= frame.top && controls.bottom <= frame.bottom, `${width}px: controls ${JSON.stringify(controls)} outside frame ${JSON.stringify(frame)}`);
    assert.equal(await page.getByRole("group", { name: "Globe view" }).getByRole("button").count(), 4);

    // (c) cursor states over the live stage.
    // Find a point on the Earth: move down the frame's middle until the page
    // reports the pointer over it.
    const cx = frame.left + frame.width / 2;
    let onEarth = null;
    for (let y = frame.top + 80; y < frame.bottom - 80 && !onEarth; y += 10) {
      await page.mouse.move(cx, y);
      if (await page.evaluate(() => document.body.classList.contains("over-globe"))) onEarth = [cx, y + 20];
    }
    assert.ok(onEarth, `${width}px: no point on the Earth found`);
    assert.equal(await page.locator("#globe-host").evaluate((el) => getComputedStyle(el).cursor), "none");
    // The crosshair fades in over 0.2 s.
    await page.waitForFunction(() => getComputedStyle(document.getElementById("crosshair")).opacity === "1");
    await page.mouse.move(frame.left + 14, frame.bottom - 14);
    assert.ok(await page.evaluate(() => document.body.classList.contains("over-stage")));
    assert.equal(await page.locator("#globe-host").evaluate((el) => getComputedStyle(el).cursor), "grab");
    await page.mouse.move(onEarth[0], onEarth[1]);
    await page.mouse.down();
    await page.mouse.move(onEarth[0] + 40, onEarth[1] + 10, { steps: 4 });
    assert.ok(await page.evaluate(() => document.body.classList.contains("globe-dragging")));
    assert.equal(await page.locator("#globe-host").evaluate((el) => getComputedStyle(el).cursor), "grabbing");
    await page.mouse.up();
    assert.ok(!(await page.evaluate(() => document.body.classList.contains("globe-dragging"))));
    await page.mouse.move(5, 5);

    // (e) a click on the Earth sets a new observer; the hero line follows it.
    const before = await page.locator("#hero-observer-coords").innerText();
    await page.mouse.click(onEarth[0], onEarth[1]);
    await page.waitForFunction((old) => document.getElementById("hero-observer-coords").innerText !== old, before);
    assert.equal(await page.locator("#hero-observer-coords").innerText(), await page.locator("#live-obs-coords").innerText());
    await page.locator("#gz-reset").click();
    await page.waitForFunction(() => !window.__sidereonGlobe.state().tweening);

    // (a) zoomed in, the globe is clipped to the live stage frame.
    assert.equal(await clipEdges(page), null, `${width}px: clipped before zooming`);
    await page.locator("#gz-in").click();
    await page.locator("#gz-in").click();
    await page.waitForFunction(() => window.__sidereonGlobe.state().zoomedIn === 1);
    await page.waitForFunction(() => getComputedStyle(document.getElementById("globe-host")).clipPath !== "none");
    assertClippedTo(width, await clipEdges(page), await rect(page, ".live-stage-frame"), "zoomed");
    const outside = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("#globe-host") !== null, [frame.left - 6, frame.top + frame.height / 2]);
    const inside = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("#globe-host") !== null, [onEarth[0], onEarth[1]]);
    assert.equal(outside, false, `${width}px: the globe takes input outside its frame`);
    assert.equal(inside, true, `${width}px: the globe takes no input inside its frame`);
    await page.screenshot({ path: `${OUT}/globe-zoomed-${width}.png` });

    // Scroll in steps while it stays zoomed: the clip follows the frame. The
    // clip moves with the globe, in the globe's next frame after a scroll.
    let steps = 0;
    for (let i = 0; i < 6; i++) {
      await page.mouse.move(frame.left + frame.width / 2, 300);
      const y0 = await page.evaluate(() => window.scrollY);
      await page.mouse.wheel(0, 60);
      await page.waitForFunction((y) => window.scrollY !== y, y0);
      const f0 = (await state(page)).frames;
      await page.waitForFunction((f) => window.__sidereonGlobe.state().frames >= f + 2, f0);
      if ((await state(page)).zoomedIn === 0) break;
      assertClippedTo(width, await clipEdges(page), await rect(page, ".live-stage-frame"), `scroll step ${i + 1}`);
      steps++;
    }
    assert.ok(steps >= 2, `${width}px: only ${steps} scroll steps stayed zoomed`);
    r.zoomedScrollSteps = steps;
    await page.screenshot({ path: `${OUT}/globe-zoomed-scrolled-${width}.png` });
    await centerLiveStage(page);
    await page.locator("#gz-reset").click();
    await page.waitForFunction(() => window.__sidereonGlobe.state().zoomedIn === 0);
    await page.waitForFunction(() => getComputedStyle(document.getElementById("globe-host")).clipPath === "none");

    // (d) the static toggle, from the keyboard.
    const toggle = page.getByRole("button", { name: "Static globe" });
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    const a0 = (await state(page)).azimuthRad;
    await page.waitForTimeout(1200);
    const spinning = await state(page);
    assert.ok(spinning.autoRotate && Math.abs(spinning.azimuthRad - a0) > 1e-3, `${width}px: not rotating (${a0} → ${spinning.azimuthRad})`);
    r.rotating = await busyMs(page, 3000);
    await toggle.focus();
    await page.keyboard.press("Enter");
    assert.equal(await toggle.getAttribute("aria-pressed"), "true");
    assert.ok(await page.evaluate(() => document.body.classList.contains("motion-static")));
    await page.waitForTimeout(300);
    const s0 = await state(page);
    await page.waitForTimeout(1500);
    const s1 = await state(page);
    assert.equal(s1.autoRotate, false);
    assert.ok(Math.abs(s1.azimuthRad - s0.azimuthRad) < 1e-9, `${width}px: still rotating when static (${s0.azimuthRad} → ${s1.azimuthRad})`);
    assert.equal(await page.locator(".live-stage .lv-dot").evaluate((el) => getComputedStyle(el).animationName), "none");
    r.static = await busyMs(page, 3000);
    // Static redraws with the 4 Hz satellite updates.
    assert.ok(r.static.fps <= 5, `${width}px: static redraws ${r.static.fps.toFixed(1)}/s (rotating ${r.rotating.fps.toFixed(1)}/s)`);
    assert.ok(r.static.busy < r.rotating.busy, `${width}px: static main thread ${r.static.busy.toFixed(0)} ms vs rotating ${r.rotating.busy.toFixed(0)} ms per 3 s`);
    await page.keyboard.press("Space");
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    const b0 = (await state(page)).azimuthRad;
    await page.waitForTimeout(1200);
    assert.ok(Math.abs((await state(page)).azimuthRad - b0) > 1e-3, `${width}px: rotation did not resume`);

    // (f) the focus view, opened with the constellation panel centered.
    await page.locator("#legend-panel").evaluate((el) => {
      const r = el.getBoundingClientRect();
      window.scrollBy(0, r.top + r.height / 2 - window.innerHeight / 2);
    });
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "Expand globe view" }).click();
    await page.locator("#overlay").waitFor({ state: "visible" });
    await page.waitForFunction(() => document.body.classList.contains("globe-focus"));
    const focusedOnOpen = await page.evaluate(() => document.activeElement?.id);
    const settle = async () => {
      const f = (await state(page)).frames;
      await page.waitForFunction((n) => window.__sidereonGlobe.state().frames >= n + 2, f);
    };
    await settle();
    const card = await rect(page, "#overlay .overlay-card");
    const topmost = (x, y, selector) =>
      page.evaluate(([px, py, sel]) => {
        const hit = document.elementFromPoint(px, py)?.closest(sel);
        return hit ? hit.id || hit.tagName : null;
      }, [x, y, selector]);
    for (const id of ["gz-in", "gz-out", "gz-reset", "gz-motion"]) {
      const b = await rect(page, `#${id}`);
      assert.ok(b.left >= 0 && b.right <= width && b.top >= 0 && b.bottom <= 900, `${width}px focus: #${id} off screen at ${JSON.stringify(b)}`);
      assert.equal(await topmost(b.left + b.width / 2, b.top + b.height / 2, "#globe-zoom button"), id, `${width}px focus: #${id} is covered`);
    }
    await page.locator("#gz-in").click();
    await page.locator("#gz-in").click();
    await page.waitForFunction(() => window.__sidereonGlobe.state().zoomedIn === 1);
    await settle();
    const focusClip = await clipEdges(page);
    assert.equal(focusClip, null, `${width}px focus: the zoomed globe is clipped to ${JSON.stringify(focusClip)}`);
    // Points across the window beside the card reach the globe.
    const misses = [];
    for (const y of [200, 450, 750]) {
      for (const t of [0.1, 0.5, 0.9]) {
        const x = Math.round(t * (card.left - 20));
        if ((await topmost(x, y, "#globe-host")) !== "globe-host") misses.push([x, y]);
      }
    }
    assert.deepEqual(misses, [], `${width}px focus: these points do not reach the zoomed globe`);
    assert.equal(focusedOnOpen, "overlay-close", `${width}px focus: keyboard focus not in the card on open`);
    // The cursor states hold across the focus view.
    await page.mouse.move(Math.round(0.5 * (card.left - 20)), 450);
    assert.ok(await page.evaluate(() => /\bover-(globe|stage)\b/.test(document.body.className)), `${width}px focus: no cursor state over the globe`);
    await page.screenshot({ path: `${OUT}/globe-focus-zoomed-${width}.png` });
    r.focus = { controls: "on screen", zoomedClip: "none" };
    await page.keyboard.press("Escape");
    await page.locator("#overlay").waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Expand globe view", `${width}px focus: keyboard focus not returned`);
    // Closed, the controls dock into a stage frame again.
    await page.waitForFunction(() => document.getElementById("globe-zoom").classList.contains("docked"));
    await page.mouse.move(5, 5);

    assert.deepEqual(errors, [], `${width}px: page errors`);
    await page.close();
  }

  // A visitor who prefers reduced motion starts with the static globe.
  const { page, errors } = await open(browser, 1440, { reducedMotion: "reduce" });
  await centerLiveStage(page);
  assert.equal(await page.getByRole("button", { name: "Static globe" }).getAttribute("aria-pressed"), "true");
  const r0 = await state(page);
  await page.waitForTimeout(1500);
  const r1 = await state(page);
  assert.equal(r1.autoRotate, false);
  assert.ok(Math.abs(r1.azimuthRad - r0.azimuthRad) < 1e-9, `reduced motion: rotating (${r0.azimuthRad} → ${r1.azimuthRad})`);
  assert.deepEqual(errors, []);
  report.reducedMotion = { static: true };
} finally {
  await browser.close();
}
for (const [width, r] of Object.entries(report)) console.log(width, JSON.stringify(r));
console.log("Globe clip, controls, cursors, static mode, focus view and hero observer verified at 800 and 1440 px.");
