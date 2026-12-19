import { defineConfig } from "vite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Single source of truth for the on-screen version badge: read the ACTUAL
// installed @neilberkman/sidereon version at config time and expose it to the
// app. The badge then always equals the lib version the demo really consumes.
// Read the file directly (its package exports block subpath access).
const pkgPath = fileURLToPath(
  new URL("./node_modules/@neilberkman/sidereon/package.json", import.meta.url),
);
const sidereonVersion: string = JSON.parse(readFileSync(pkgPath, "utf8")).version;

// The engine binary is built as *.br.wasm. The deploy uploads it brotli-compressed, and the CDN labels that name
// `Content-Encoding: br`. The page and the worker bundle name it alike, so the build holds one copy.
const output = {
  assetFileNames: ({ names }: { names: string[] }) =>
    names.some((name) => name.endsWith(".wasm")) ? "assets/[name]-[hash].br.wasm" : "assets/[name]-[hash][extname]",
};

export default defineConfig({
  // wasm-pack web output + explicit ?url wasm import; no extra plugins needed.
  server: { port: 5173 },
  build: { target: "esnext", rolldownOptions: { output } },
  worker: { rolldownOptions: { output } },
  define: {
    __SIDEREON_VERSION__: JSON.stringify(sidereonVersion),
  },
});
