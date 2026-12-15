import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "vite";

// The SP3 + SPP examples solve the same pseudoranges against the same SP3 data
// in every language, and five of them state the ECEF position they print. Run
// the JavaScript example as written and hold each stated position to the
// engine's solution at the precision it is stated: 0.1 m for Rust's printed
// struct, the nearest metre elsewhere.
const STATED = {
  rust: { re: /x_m: (-?[\d.]+), y_m: (-?[\d.]+), z_m: (-?[\d.]+) \}/, tolM: 0.05 },
  python: { re: /ECEF m ~ \[(-?\d+), (-?\d+), (-?\d+)\]/, tolM: 0.5 },
  c: { re: /\/\* ~(-?\d+) (-?\d+) (-?\d+) \*\//, tolM: 0.5 },
  elixir: { re: /ECEF m ~ \{(-?\d+), (-?\d+), (-?\d+)\}/, tolM: 0.5 },
  js: { re: /ECEF m ~ \[(-?\d+), (-?\d+), (-?\d+)\]/, tolM: 0.5 },
};

test("each SP3 SPP example states the position the engine solves from its inputs", async () => {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), "node_modules/@neilberkman/sidereon/package.json"), "utf8"));
  globalThis.__SIDEREON_VERSION__ = pkg.version;
  const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false }, appType: "custom" });
  try {
    const { LANGUAGES, stripFold } = await vite.ssrLoadModule("/src/snippets.ts");
    const spp = Object.fromEntries(LANGUAGES.map((l) => [l.id, stripFold(l.caps.spp)]));

    // The Node build needs no init(); everything after it runs unchanged.
    const lines = spp.js.split("\n");
    assert.equal(lines[0], 'import init, { loadSp3 } from "@neilberkman/sidereon";');
    assert.ok(lines.includes("await init();"));
    const body = lines.slice(1).filter((line) => line !== "await init();").join("\n");
    const sidereon = await import("@neilberkman/sidereon");
    const logged = [];
    const AsyncFunction = (async () => {}).constructor;
    await new AsyncFunction("loadSp3", "console", body)(sidereon.loadSp3, { log: (...args) => logged.push(args) });
    const solved = Array.from(logged[0][0]);
    assert.equal(solved.length, 3);

    for (const [lang, { re, tolM }] of Object.entries(STATED)) {
      const match = spp[lang].match(re);
      assert.ok(match, `${lang}: no stated position`);
      const stated = match.slice(1, 4).map(Number);
      for (let axis = 0; axis < 3; axis++) {
        assert.ok(
          Math.abs(stated[axis] - solved[axis]) <= tolM,
          `${lang} axis ${axis}: states ${stated[axis]}, engine ${pkg.version} solves ${solved[axis]}`,
        );
      }
    }
  } finally {
    await vite.close();
  }
});
