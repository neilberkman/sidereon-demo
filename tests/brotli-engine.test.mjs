import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";

const SCRIPT = join(process.cwd(), "scripts/brotli-engine.mjs");

// Minimal valid WebAssembly module header followed by a custom section payload.
function fakeWasm(tag) {
  const payload = Buffer.from(tag, "utf8");
  return Buffer.concat([Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]), payload]);
}

function runBrotliEngine(dist, out) {
  return spawnSync(process.execPath, [SCRIPT, dist, out], { encoding: "utf8" });
}

test("compresses assets/*.br.wasm and clears stale files from <out>", () => {
  const root = mkdtempSync(join(tmpdir(), "brotli-engine-"));
  try {
    const dist = join(root, "dist");
    const out = join(root, "dist-br");
    const firstRaw = fakeWasm("engine-first-".repeat(64));
    mkdirSync(join(dist, "assets"), { recursive: true });
    writeFileSync(join(dist, "assets/sidereon_bg-old.br.wasm"), firstRaw);

    const first = runBrotliEngine(dist, out);
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.ok(readFileSync(join(dist, "assets/sidereon_bg-old.br.wasm")).equals(firstRaw));
    assert.ok(brotliDecompressSync(readFileSync(join(out, "assets/sidereon_bg-old.br.wasm"))).equals(firstRaw));

    // Replace the build with a new engine hash and leave an unrelated file in <out>.
    rmSync(join(dist, "assets/sidereon_bg-old.br.wasm"));
    const secondRaw = fakeWasm("engine-second-".repeat(64));
    writeFileSync(join(dist, "assets/sidereon_bg-new.br.wasm"), secondRaw);
    writeFileSync(join(out, "stale.txt"), "stale");

    const second = runBrotliEngine(dist, out);
    assert.equal(second.status, 0, second.stderr || second.stdout);
    assert.equal(existsSync(join(out, "assets/sidereon_bg-old.br.wasm")), false, "stale engine was not removed");
    assert.equal(existsSync(join(out, "stale.txt")), false, "stale file was not removed");

    const outFiles = readdirSync(out, { recursive: true }).filter((entry) => entry.endsWith(".wasm"));
    assert.deepEqual(outFiles, ["assets/sidereon_bg-new.br.wasm"]);
    assert.ok(brotliDecompressSync(readFileSync(join(out, "assets/sidereon_bg-new.br.wasm"))).equals(secondRaw));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects <out> equal to, inside, containing, or symlinked to <dist> without modifying <dist>", () => {
  const root = mkdtempSync(join(tmpdir(), "brotli-engine-"));
  try {
    const dist = join(root, "dist");
    const raw = fakeWasm("engine-overlap-".repeat(64));
    mkdirSync(join(dist, "assets"), { recursive: true });
    const engineFile = join(dist, "assets/sidereon_bg-abc.br.wasm");
    const indexFile = join(dist, "index.html");
    writeFileSync(engineFile, raw);
    writeFileSync(indexFile, "<!doctype html>");

    const symlinkOut = join(root, "dist-link");
    symlinkSync(dist, symlinkOut);
    const outsideTarget = join(root, "outside");
    mkdirSync(outsideTarget);
    const symlinkInsideDist = join(dist, "out-link");
    symlinkSync(outsideTarget, symlinkInsideDist);

    for (const [label, out] of [
      ["same directory", dist],
      ["inside dist", join(dist, "nested-out")],
      ["parent containing dist", dirname(dist)],
      ["symlink to dist", symlinkOut],
      ["symlink inside dist", symlinkInsideDist],
    ]) {
      const res = runBrotliEngine(dist, out);
      assert.notEqual(res.status, 0, `expected failure for <out> ${label}`);
      assert.ok(readFileSync(engineFile).equals(raw), `dist engine modified when <out> was ${label}`);
      assert.equal(readFileSync(indexFile, "utf8"), "<!doctype html>", `dist index modified when <out> was ${label}`);
    }
    assert.equal(existsSync(join(dist, "nested-out")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects non-WebAssembly input such as already-compressed bytes", () => {
  const root = mkdtempSync(join(tmpdir(), "brotli-engine-"));
  try {
    const dist = join(root, "dist");
    const out = join(root, "dist-br");
    mkdirSync(join(dist, "assets"), { recursive: true });
    const compressed = brotliCompressSync(fakeWasm("already-compressed"));
    writeFileSync(join(dist, "assets/sidereon_bg-abc.br.wasm"), compressed);

    const res = runBrotliEngine(dist, out);
    assert.notEqual(res.status, 0, "expected failure for input without \\0asm header");
    assert.equal(existsSync(out), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects engine binaries outside assets/*.br.wasm", () => {
  for (const relPath of [
    "sidereon_bg-abc.br.wasm",
    "assets/nested/sidereon_bg-abc.br.wasm",
    "assets/sidereon_bg-abc.wasm",
    "assets/.br.wasm",
  ]) {
    const root = mkdtempSync(join(tmpdir(), "brotli-engine-"));
    try {
      const dist = join(root, "dist");
      const out = join(root, "dist-br");
      const target = join(dist, relPath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, fakeWasm("path-check"));

      const res = runBrotliEngine(dist, out);
      assert.notEqual(res.status, 0, `expected failure for ${relPath}`);
      assert.equal(existsSync(out), false, `<out> should not be created for ${relPath}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
