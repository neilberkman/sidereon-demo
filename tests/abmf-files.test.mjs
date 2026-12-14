import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "vite";

test("the ABMF navigation file is requested and read when the observation file is missing", async () => {
  const nav = new Uint8Array(readFileSync(join(process.cwd(), "public/data/abmf_nav.rnx")));
  let requested = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const path = new URL(String(input), "http://localhost").pathname;
    requested.push(path);
    if (path === "/data/abmf_nav.rnx") return new Response(nav);
    return new Response("Not Found", { status: 404, statusText: "Not Found" });
  };

  const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false }, appType: "custom" });
  try {
    const engine = await vite.ssrLoadModule("/src/engine.ts");

    // The solve fails on the missing observation file, but both files were
    // requested together, not the navigation file only after the observation
    // file had loaded.
    await assert.rejects(engine.loadSppData(), /abmf_obs\.rnx -> 404 Not Found/);
    assert.deepEqual(requested.sort(), ["/data/abmf_nav.rnx", "/data/abmf_obs.rnx"]);

    // The attitude panel and the solve share one request per file: the
    // navigation bytes arrive whatever happens to the observation file.
    requested = [];
    const files = engine.fetchAbmfFiles();
    assert.equal((await files.nav).byteLength, nav.byteLength);
    await assert.rejects(engine.loadSppData(files), /abmf_obs\.rnx -> 404 Not Found/);
    assert.deepEqual(requested.sort(), ["/data/abmf_nav.rnx", "/data/abmf_obs.rnx"]);
  } finally {
    await vite.close();
    globalThis.fetch = originalFetch;
  }
});
