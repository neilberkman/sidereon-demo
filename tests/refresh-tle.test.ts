import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseRefreshManifest } from "../src/tle-freshness.js";

const GROUPS = ["gps-ops", "galileo", "glo-ops", "beidou"];
const DATA = join(process.cwd(), "public/data");

function run(args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("bash", args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
  });
}

test("a Space-Track fallback records its own source and retrieval time for that file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tle-refresh-"));
  const earlier = "2020-01-01T00:00:00Z";
  for (const g of GROUPS) cpSync(join(DATA, `${g}.tle`), join(dir, `${g}.tle`));
  // State in the format written before per-file records existed.
  writeFileSync(
    join(dir, "tle-refresh.json"),
    JSON.stringify({
      refreshedAt: earlier,
      sources: Object.fromEntries(GROUPS.map((g) => [g, "celestrak"])),
      fetched: Object.fromEntries(GROUPS.map((g) => [g, earlier])),
    }),
  );
  const galileo = readFileSync(join(DATA, "galileo.tle"), "utf8");
  // CelesTrak answers every group but Galileo, which comes back with a single
  // record; Space-Track returns bare element lines for the requested numbers.
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/NORAD/elements/gp.php") {
      const group = url.searchParams.get("GROUP") ?? "";
      const body =
        group === "galileo" ? `${galileo.split(/\r?\n/).slice(0, 3).join("\n")}\n` : readFileSync(join(DATA, `${group}.tle`));
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(body);
    } else if (url.pathname === "/ajaxauth/login") {
      res.writeHead(200, { "set-cookie": "session=1; Path=/" });
      res.end("");
    } else if (url.pathname.startsWith("/basicspacedata/query/class/gp/NORAD_CAT_ID/")) {
      const lines = galileo.split(/\r?\n/).filter((l) => l.startsWith("1 ") || l.startsWith("2 "));
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`${lines.join("\n")}\n`);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const startMs = Math.floor(Date.now() / 1000) * 1000;
  try {
    const { code, output } = await run(["scripts/refresh-tle.sh"], {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      DATA_DIR: dir,
      CELESTRAK_BASE: base,
      SPACETRACK_BASE: base,
      REFRESH_ALLOW_HTTP: "1",
      REFRESH_PAUSE_S: "0",
      REFRESH_RETRY_DELAY_S: "0",
      SPACETRACK_IDENTITY: "user",
      SPACETRACK_PASSWORD: "password",
    });
    assert.equal(code, 0, output);
    assert.match(output, /galileo: refreshed from Space-Track/, output);
    const doc = JSON.parse(readFileSync(join(dir, "tle-refresh.json"), "utf8"));

    assert.equal(doc.files?.galileo?.source, "space-track");
    assert.ok(Date.parse(doc.files.galileo.retrieved) >= startMs, `galileo retrieved ${doc.files.galileo.retrieved}`);
    for (const g of ["gps-ops", "glo-ops", "beidou"]) {
      assert.equal(doc.files[g]?.source, "celestrak", g);
      assert.ok(Date.parse(doc.files[g].retrieved) >= startMs, `${g} retrieved ${doc.files[g].retrieved}`);
    }
    // The 2-hour guard remembers CelesTrak fetches only.
    assert.equal(doc.fetched.galileo, earlier);
    assert.equal(doc.sources.galileo, "space-track");

    const manifest = parseRefreshManifest(doc);
    assert.equal(manifest.source, "celestrak + space-track.org (18 SDS)");
    assert.equal(manifest.files.galileo.source, "space-track");
    assert.equal(manifest.files.galileo.retrieved?.toISOString().replace(".000Z", "Z"), doc.files.galileo.retrieved);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
