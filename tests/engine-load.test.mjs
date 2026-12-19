import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

// Minimal valid WebAssembly module (magic + version 1).
const MINIMAL_WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

async function withFreshEngine(fn) {
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  const originalFetch = globalThis.fetch;
  const originalCompileStreaming = WebAssembly.compileStreaming;
  try {
    const loadFresh = async () => {
      vite.moduleGraph.invalidateAll();
      return vite.ssrLoadModule("/src/engine.ts");
    };
    await fn(loadFresh, originalCompileStreaming);
  } finally {
    WebAssembly.compileStreaming = originalCompileStreaming;
    globalThis.fetch = originalFetch;
    await vite.close();
  }
}

test("loadEngineModule falls back to arrayBuffer compilation for parameterized and non-wasm MIME types", async () => {
  await withFreshEngine(async (loadFresh, realCompileStreaming) => {
    for (const contentType of [
      "application/wasm; charset=utf-8",
      "application/wasm;",
      "application/wasm+custom",
      "application/octet-stream",
      null,
    ]) {
      let streamingCalls = 0;
      WebAssembly.compileStreaming = (...args) => {
        streamingCalls++;
        return realCompileStreaming.apply(WebAssembly, args);
      };
      let fetches = 0;
      const engine = await loadFresh();
      globalThis.fetch = async (input) => {
        assert.equal(String(input), engine.ENGINE_WASM_URL);
        fetches++;
        const headers = contentType === null ? undefined : { "content-type": contentType };
        return new Response(MINIMAL_WASM, { status: 200, headers });
      };

      const mod = await engine.loadEngineModule();
      assert.ok(mod instanceof WebAssembly.Module, `content-type ${JSON.stringify(contentType)}`);
      assert.equal(fetches, 1, `content-type ${JSON.stringify(contentType)}: fetch count`);
      assert.equal(streamingCalls, 0, `content-type ${JSON.stringify(contentType)}: should skip compileStreaming`);
    }
  });
});

test("loadEngineModule uses compileStreaming for exact application/wasm and falls back when unavailable", async () => {
  await withFreshEngine(async (loadFresh, realCompileStreaming) => {
    let streamingCalls = 0;
    WebAssembly.compileStreaming = (...args) => {
      streamingCalls++;
      return realCompileStreaming.apply(WebAssembly, args);
    };
    const engine = await loadFresh();
    let fetches = 0;
    globalThis.fetch = async () => {
      fetches++;
      return new Response(MINIMAL_WASM, {
        status: 200,
        headers: { "content-type": "application/wasm" },
      });
    };

    const [first, second] = await Promise.all([engine.loadEngineModule(), engine.loadEngineModule()]);
    assert.ok(first instanceof WebAssembly.Module);
    assert.equal(first, second);
    assert.equal(fetches, 1);
    assert.equal(streamingCalls, 1);

    // Mixed-case application/wasm tries compileStreaming first and still
    // succeeds via arrayBuffer if a runtime's compileStreaming rejects the
    // header before reading the body.
    streamingCalls = 0;
    const engineMixed = await loadFresh();
    globalThis.fetch = async () =>
      new Response(MINIMAL_WASM, {
        status: 200,
        headers: { "content-type": "Application/Wasm" },
      });
    const mixed = await engineMixed.loadEngineModule();
    assert.ok(mixed instanceof WebAssembly.Module);
    assert.equal(streamingCalls, 1);

    // Without WebAssembly.compileStreaming, exact application/wasm falls back
    // to WebAssembly.compile(await response.arrayBuffer()).
    WebAssembly.compileStreaming = undefined;
    const engineNoStream = await loadFresh();
    globalThis.fetch = async () =>
      new Response(MINIMAL_WASM, {
        status: 200,
        headers: { "content-type": "application/wasm" },
      });
    const fallback = await engineNoStream.loadEngineModule();
    assert.ok(fallback instanceof WebAssembly.Module);
  });
});

test("loadEngineModule surfaces compile errors and retries after a failed load", async () => {
  await withFreshEngine(async (loadFresh) => {
    const engine = await loadFresh();
    let attempt = 0;
    globalThis.fetch = async () => {
      attempt++;
      const bytes = attempt === 1 ? new Uint8Array([0xde, 0xad, 0xbe, 0xef]) : MINIMAL_WASM;
      return new Response(bytes, {
        status: 200,
        headers: { "content-type": "application/wasm" },
      });
    };

    await assert.rejects(engine.loadEngineModule(), WebAssembly.CompileError);
    const mod = await engine.loadEngineModule();
    assert.ok(mod instanceof WebAssembly.Module);
    assert.equal(attempt, 2);
  });
});
