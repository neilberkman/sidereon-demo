import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

// TLE line checksum: digits plus one per minus sign over columns 1-68, mod 10.
function withChecksum(line) {
  let sum = 0;
  for (const c of line.slice(0, 68)) sum += c === "-" ? 1 : c >= "0" && c <= "9" ? Number(c) : 0;
  return line.slice(0, 68) + String(sum % 10);
}

function record(name, epochField) {
  return [
    name,
    withChecksum(`1 43539U 18057A   ${epochField}  .00000002  00000+0  00000+0 0  999`),
    withChecksum("2 43539  55.2202 161.5622 0108322 235.4461 139.6843  1.00251574 3086"),
  ].join("\n");
}

test("element sets dated past the end of their year are skipped before propagation", async () => {
  const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false }, appType: "custom" });
  try {
    const engine = await vite.ssrLoadModule("/src/engine.ts");
    const text = [
      record("BEIDOU-3 M1 (C19)", "26347.00000000"),
      record("BEIDOU-3 M2 (C20)", "26999.00000000"),
      record("BEIDOU-3 M3 (C21)", "26366.50000000"),
    ].join("\n");
    const sats = engine.parseTleFile(text, "BDS");
    assert.deepEqual(
      sats.map((s) => s.name),
      ["BEIDOU-3 M1 (C19)"],
    );
  } finally {
    await vite.close();
  }
});
