import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "vite";

// The TEC map recovers vertical TEC from the engine's zenith slant delay. At a
// grid node of the map's epoch that must give back the product's own value:
// the inversion constant is the engine's, so only rounding separates them.
test("the TEC map shows the IONEX product's vertical TEC at its grid nodes", async () => {
  const ionexBytes = readFileSync(join(process.cwd(), "public/data/global.ionex"));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path !== "/data/global.ionex") return new Response("not found", { status: 404 });
    return new Response(new Uint8Array(ionexBytes));
  };

  const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false }, appType: "custom" });
  try {
    const engine = await vite.ssrLoadModule("/src/engine.ts");
    const field = await engine.loadTecField();

    const nodeVtec = new Map();
    for (const s of field.ionex.tecSamples()) {
      if (s.epochJ2000S === field.epochJ2000S && Number.isFinite(s.vtecTecu)) {
        nodeVtec.set(`${s.latDeg},${s.lonDeg}`, s.vtecTecu);
      }
    }

    let compared = 0;
    field.lat.forEach((lat, i) => {
      field.lon.forEach((lon, j) => {
        const expected = nodeVtec.get(`${lat},${lon}`);
        if (expected === undefined || !Number.isFinite(field.vtec[i][j])) return;
        compared++;
        assert.ok(
          Math.abs(field.vtec[i][j] - expected) <= 1e-9,
          `${lat}, ${lon}: map ${field.vtec[i][j]} TECU, product ${expected} TECU`,
        );
      });
    });
    assert.ok(compared > 1000, `${compared} nodes compared`);
  } finally {
    await vite.close();
    globalThis.fetch = originalFetch;
  }
});
