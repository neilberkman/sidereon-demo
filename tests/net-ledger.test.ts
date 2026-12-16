import assert from "node:assert/strict";
import test from "node:test";
import { FetchLedger, awaitingText, pillText } from "../src/net-ledger.js";

const BASE = "https://sidereon.dev/";
const ENGINE = "/assets/sidereon_bg-Dh0sYF_S.wasm";

test("each exhibit data file is expected once, wherever and whenever it loads", () => {
  const ledger = new FetchLedger(ENGINE);
  assert.equal(ledger.record("/data/abmf_obs.rnx", BASE), true);
  // A panel that loads its file on first view, after the solve is already up.
  assert.equal(ledger.record("https://sidereon.dev/data/global.ionex", BASE), true);
  assert.equal(ledger.record("/assets/sidereon_bg-Dh0sYF_S.wasm", BASE), true);
  assert.deepEqual(ledger.unexpected, []);
});

test("a repeated data file or any other request is unexpected", () => {
  const ledger = new FetchLedger(ENGINE);
  ledger.record("/data/gps-ops.tle", BASE);
  assert.equal(ledger.record("/data/gps-ops.tle", BASE), false);
  assert.equal(ledger.record("https://example.com/solve", BASE), false);
  assert.deepEqual(ledger.unexpected, ["/data/gps-ops.tle", "https://example.com/solve"]);
});

test("a retried data file is expected once more, and only that file", () => {
  const ledger = new FetchLedger(ENGINE);
  assert.equal(ledger.record("/data/abmf_nav.rnx", BASE), true);
  ledger.allowRetry("/data/abmf_nav.rnx", BASE);
  assert.equal(ledger.record("https://sidereon.dev/data/abmf_nav.rnx", BASE), true);
  assert.equal(ledger.record("/data/abmf_nav.rnx", BASE), false); // a third request
  // A path that is not a listed data file, or another origin, stays unexpected.
  ledger.allowRetry("/data/extra.rnx", BASE);
  assert.equal(ledger.record("/data/extra.rnx", BASE), false);
  ledger.allowRetry("https://cdn.example.com/data/abmf_obs.rnx", BASE);
  assert.equal(ledger.record("https://cdn.example.com/data/abmf_obs.rnx", BASE), false);
  assert.deepEqual(ledger.unexpected, ["/data/abmf_nav.rnx", "/data/extra.rnx", "https://cdn.example.com/data/abmf_obs.rnx"]);
});

test("only the engine's own binary is an expected WebAssembly request", () => {
  const ledger = new FetchLedger(ENGINE);
  assert.equal(ledger.record("/assets/other_bg-1a2b3c4d.wasm", BASE), false);
  assert.equal(ledger.record("/data/extra.wasm", BASE), false);
  assert.equal(ledger.record("https://sidereon.dev/assets/sidereon_bg-Dh0sYF_S.wasm", BASE), true);
  assert.equal(ledger.record(ENGINE, BASE), false); // a second fetch
  assert.deepEqual(ledger.unexpected, ["/assets/other_bg-1a2b3c4d.wasm", "/data/extra.wasm", ENGINE]);
  assert.deepEqual(ledger.assets(), [ENGINE]);
});

test("a listed path or a WebAssembly binary from another origin is unexpected", () => {
  const ledger = new FetchLedger(ENGINE);
  assert.equal(ledger.record("https://cdn.example.com/data/abmf_obs.rnx", BASE), false);
  assert.equal(ledger.record("https://cdn.example.com/pkg/engine_bg.wasm", BASE), false);
  assert.equal(ledger.record("http://sidereon.dev/data/global.ionex", BASE), false);
  // The page's own first fetch of the same file is still expected.
  assert.equal(ledger.record("/data/abmf_obs.rnx", BASE), true);
  assert.deepEqual(ledger.unexpected, [
    "https://cdn.example.com/data/abmf_obs.rnx",
    "https://cdn.example.com/pkg/engine_bg.wasm",
    "http://sidereon.dev/data/global.ionex",
  ]);
  assert.deepEqual(ledger.assets(), ["/data/abmf_obs.rnx"]);
});

test("pills report loading, in-tab computation, failure and unexpected requests", () => {
  assert.equal(pillText(undefined, 0), "LOADING");
  assert.equal(pillText("ready", 0), "COMPUTED IN THIS TAB");
  assert.equal(pillText("failed", 0), "UNAVAILABLE");
  assert.equal(pillText("ready", 2), "NET 2 UNEXPECTED");
});

test("a panel whose inputs failed keeps the reason on every redraw", () => {
  const failure = "track unavailable: fetch /data/track-cleanup-gsdc-mtv.json -> 404 Not Found";
  assert.equal(awaitingText(undefined, undefined, "loading track…"), "loading track…");
  assert.equal(awaitingText("failed", failure, "loading track…"), failure);
  assert.equal(awaitingText("ready", undefined, "waiting"), "waiting");
});
