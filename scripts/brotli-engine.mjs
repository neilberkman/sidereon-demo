// Write the build's engine binary (assets/*.br.wasm) brotli-compressed to <out>, under the same relative path. The CDN
// compresses other files itself but only gzips WebAssembly, so the deploy uploads these bytes and a CDN rule for
// /assets/*.br.wasm labels them.
// usage: node scripts/brotli-engine.mjs <dist> <out>
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";

const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d]);

function canonicalPath(targetPath) {
  const abs = resolve(targetPath);
  const tail = [];
  let cur = abs;
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    tail.unshift(basename(cur));
    cur = parent;
  }
  return join(existsSync(cur) ? realpathSync(cur) : cur, ...tail);
}

function isSameOrInside(parent, child) {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

const [dist, out] = process.argv.slice(2);
assert.ok(dist && out && process.argv.length === 4, "usage: brotli-engine.mjs <dist> <out>");

const distDir = realpathSync(resolve(dist));
const outPath = resolve(out);
const outCanonical = canonicalPath(outPath);
const outLogical = join(canonicalPath(dirname(outPath)), basename(outPath));
for (const candidate of [outCanonical, outLogical]) {
  assert.ok(
    !isSameOrInside(distDir, candidate) && !isSameOrInside(candidate, distDir),
    `output directory ${out} must not overlap build directory ${dist}`,
  );
}

const wasm = readdirSync(distDir, { recursive: true })
  .filter((entry) => typeof entry === "string" && entry.endsWith(".wasm") && statSync(join(distDir, entry)).isFile())
  .map((entry) => entry.split(sep).join("/"));
assert.equal(wasm.length, 1, `expected one WebAssembly file in the build, found: ${wasm.join(", ")}`);
assert.match(
  wasm[0],
  /^assets\/[^/]+\.br\.wasm$/,
  "the engine binary must be assets/*.br.wasm, the path the CDN rule matches",
);

const raw = readFileSync(join(distDir, wasm[0]));
assert.ok(
  raw.length >= WASM_MAGIC.length && raw.subarray(0, WASM_MAGIC.length).equals(WASM_MAGIC),
  `${wasm[0]} does not begin with the WebAssembly magic header`,
);

const compressed = brotliCompressSync(raw, {
  params: {
    [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
    [constants.BROTLI_PARAM_LGWIN]: constants.BROTLI_MAX_WINDOW_BITS,
    [constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
  },
});
assert.ok(brotliDecompressSync(compressed).equals(raw), "the compressed engine does not decompress to the build's bytes");

rmSync(outPath, { recursive: true, force: true });
const target = join(outPath, wasm[0]);
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, compressed);
console.log(`${wasm[0]}: ${raw.length} -> ${compressed.length} bytes`);
