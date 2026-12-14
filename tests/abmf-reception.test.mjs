import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "vite";

test("ABMF recording uses one GPS reception instant for the solve, the mask and the display", async () => {
  const files = new Map([
    ["/data/abmf_obs.rnx", "abmf_obs.rnx"],
    ["/data/abmf_nav.rnx", "abmf_nav.rnx"],
  ]);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const path = new URL(String(input), "http://localhost").pathname;
    const filename = files.get(path);
    if (!filename) return new Response("not found", { status: 404 });
    return new Response(new Uint8Array(readFileSync(join(process.cwd(), "public/data", filename))));
  };

  const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false }, appType: "custom" });
  try {
    const engine = await vite.ssrLoadModule("/src/engine.ts");
    const sidereon = await import("@neilberkman/sidereon");
    const data = await engine.loadSppData();

    // The file states GPS time; the solver and the mask see 15:32:00 GPST and
    // the display shows 15:31:42 UTC.
    assert.equal(data.reception.scale, "GPST");
    assert.equal(data.reception.gpsSecondOfWeekS, 315120);
    assert.equal(data.dayOfYear.toFixed(6), "175.647222");
    assert.equal(data.provenance.epochFile, "2026-06-24 15:32:00 GPST");
    assert.equal(data.provenance.epochUtc, "2026-06-24 15:31:42 UTC");

    // The engine's own RINEX-to-SPP assembly reads the same time fields.
    const read = (name) => new Uint8Array(readFileSync(join(process.cwd(), "public/data", name)));
    const [assembled] = sidereon.sppInputsFromRinexObs(
      sidereon.parseRinexNav(read("abmf_nav.rnx")),
      sidereon.parseRinexObs(read("abmf_obs.rnx")),
    );
    assert.equal(data.tRxJ2000S, assembled.tRxJ2000S);
    assert.equal(data.tRxSecondOfDayS, assembled.tRxSecondOfDayS);
    assert.equal(data.dayOfYear, assembled.dayOfYear);

    // Every observed satellite, GLONASS included, has an elevation from its
    // broadcast state at reception; none is left unresolved.
    const ids = data.observations.map((o) => o.satelliteId);
    assert.ok(ids.some((id) => id.startsWith("R")));
    assert.deepEqual(data.unresolvedElevations, []);
    for (const id of ids) assert.ok(Number.isFinite(data.elevationByPrnDeg[id]), `${id} elevation`);

    const raw = engine.solveSpp(data, { ionosphere: false, troposphere: false }, 0);
    assert.ok(raw.distanceFromHeaderM > 0 && raw.distanceFromHeaderM < 100, `${raw.distanceFromHeaderM} m`);
  } finally {
    await vite.close();
    globalThis.fetch = originalFetch;
  }
});
