import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { brotliCompressSync, gzipSync } from "node:zlib";

const WORKFLOW_PATH = join(process.cwd(), ".github/workflows/deploy-site.yml");
const ENGINE_REL = "assets/sidereon_bg-test1234.br.wasm";
const RAW_WASM = Buffer.concat([
  Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
  Buffer.from("sidereon-engine-bytes-".repeat(64), "utf8"),
]);
const BR_WASM = brotliCompressSync(RAW_WASM);
const INDEX_HTML = Buffer.from('<!doctype html><script type="module" src="/assets/index-test1234.js"></script>\n');
const INDEX_JS = Buffer.from('export const engine = "/assets/sidereon_bg-test1234.br.wasm";\n');

const PYTHON_HARNESS = `
import http.client
import os
import socket
import time
import urllib.request

LOCAL_PORT = int(os.environ["TEST_HTTP_PORT"])

class LocalConn(http.client.HTTPConnection):
    def __init__(self, host, port=None, timeout=socket._GLOBAL_DEFAULT_TIMEOUT, **kwargs):
        super().__init__("127.0.0.1", LOCAL_PORT, timeout=timeout)

class LocalHTTPSHandler(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(LocalConn, req)

class RejectHTTPHandler(urllib.request.HTTPHandler):
    def http_open(self, req):
        raise RuntimeError(f"unexpected plain http request: {req.full_url}")

urllib.request.install_opener(urllib.request.build_opener(LocalHTTPSHandler(), RejectHTTPHandler()))

clock = [0.0]
time.monotonic = lambda: clock[0]
def fast_sleep(seconds):
    clock[0] += seconds
time.sleep = fast_sleep

script_path = os.environ["TEST_SCRIPT_PATH"]
with open(script_path, "r", encoding="utf-8") as fh:
    source = fh.read()
exec(compile(source, script_path, "exec"), {"__name__": "__main__"})
`;

function extractStepPython(stepName) {
  const lines = readFileSync(WORKFLOW_PATH, "utf8").split(/\r?\n/);
  const stepIdx = lines.findIndex((line) => line.trim() === `- name: ${stepName}`);
  assert.notEqual(stepIdx, -1, `step not found: ${stepName}`);
  const startIdx = lines.findIndex((line, idx) => idx > stepIdx && line.trim() === "python3 - <<'PY'");
  assert.notEqual(startIdx, -1, `python block not found in step: ${stepName}`);
  const endIdx = lines.findIndex((line, idx) => idx > startIdx && line.trim() === "PY");
  assert.notEqual(endIdx, -1, `python block end not found in step: ${stepName}`);
  const body = lines.slice(startIdx + 1, endIdx);
  const indent = Math.min(...body.filter((line) => line.trim().length > 0).map((line) => line.match(/^ */)[0].length));
  return `${body.map((line) => line.slice(indent)).join("\n")}\n`;
}

const GO_PLATFORMS = [
  "darwin-amd64", "darwin-arm64",
  "linux-amd64-glibc", "linux-amd64-musl", "linux-arm64-glibc", "linux-arm64-musl",
  "windows-amd64-gnu",
];
const GO_ROUTES = ["go", "go/v3", "go/v4", ...GO_PLATFORMS.map((platform) => `go/native/${platform}/v4`)];

test("Go verifies the repository prefix for every native module and keeps both major import paths", () => {
  for (const route of GO_ROUTES) {
    const html = readFileSync(join("public", route, "index.html"), "utf8");
    const prefix = route.startsWith("go/native/") ? "go" : route;
    const expected = `sidereon.dev/${prefix} git https://github.com/neilberkman/sidereon-go`;
    const head = html.split("</head>")[0];
    const imports = [...head.matchAll(/<meta name="go-import" content="([^"]+)">/g)];
    assert.deepEqual(imports.map((match) => match[1]), [expected], route);
    if (route !== "go") assert.ok(html.includes(`<code>sidereon.dev/${route}</code>`), route);
  }
});

function makeFixtureTree(root) {
  mkdirSync(join(root, "dist/assets"), { recursive: true });
  mkdirSync(join(root, "dist-br/assets"), { recursive: true });
  writeFileSync(join(root, "dist/index.html"), INDEX_HTML);
  writeFileSync(join(root, "dist/assets/index-test1234.js"), INDEX_JS);
  writeFileSync(join(root, "dist", ENGINE_REL), RAW_WASM);
  writeFileSync(join(root, "dist-br", ENGINE_REL), BR_WASM);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function runWorkflowPython(stepName, cwd, handler) {
  const scriptPath = join(cwd, "step.py");
  writeFileSync(scriptPath, extractStepPython(stepName));
  const server = createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((err) => {
      res.writeHead(500);
      res.end(String(err));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn("python3", ["-c", PYTHON_HARNESS], {
        cwd,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          BUNNY_API_KEY: "test-api-key",
          TEST_HTTP_PORT: String(port),
          TEST_SCRIPT_PATH: scriptPath,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, output }));
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function acceptTokens(req) {
  const raw = String(req.headers["accept-encoding"] ?? "");
  return raw
    .split(",")
    .map((part) => part.split(";")[0].trim().toLowerCase())
    .filter(Boolean);
}

test("upload probes the bare /assets/*.br.wasm URL with browser Accept-Encoding before uploading HTML and purging", async () => {
  const root = mkdtempSync(join(tmpdir(), "deploy-site-"));
  try {
    makeFixtureTree(root);
    for (const route of GO_ROUTES) {
      mkdirSync(join(root, "dist", route), { recursive: true });
      writeFileSync(join(root, "dist", route, "index.html"), readFileSync(join("public", route, "index.html")));
    }
    const stored = new Map();
    const events = [];
    const cdnRequests = [];

    const result = await runWorkflowPython("Upload to BunnyCDN and purge", root, async (req, res) => {
      const host = req.headers.host;
      if (host === "api.bunny.net" && req.method === "GET" && req.url === "/storagezone/1616378") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ Name: "sidereon-zone", Password: "secret" }));
        return;
      }
      if (host === "ny.storage.bunnycdn.com" && req.method === "PUT") {
        const body = await readBody(req);
        const rel = req.url.replace(/^\/sidereon-zone\//, "");
        stored.set(rel, { body, contentType: req.headers["content-type"] });
        events.push(`put:${rel}`);
        res.writeHead(201);
        res.end();
        return;
      }
      if (host === "api.bunny.net" && req.method === "POST" && req.url === "/pullzone/6071487/purgeCache") {
        await readBody(req);
        events.push("purge");
        res.writeHead(204);
        res.end();
        return;
      }
      if (host === "sidereon.dev" && req.method === "GET") {
        const tokens = acceptTokens(req);
        cdnRequests.push({ url: req.url, acceptEncoding: req.headers["accept-encoding"] });
        events.push(`cdn:${req.url}`);
        // Edge rule matches exact /assets/*.br.wasm (no query string) and only labels brotli when br is accepted.
        const match = /^\/assets\/[^/?]+\.br\.wasm$/.test(req.url ?? "");
        const rel = new URL(req.url ?? "/", "https://sidereon.dev").pathname.slice(1);
        const entry = stored.get(rel);
        if (!entry) {
          res.writeHead(404);
          res.end();
          return;
        }
        const headers = [["Content-Type", entry.contentType ?? "application/octet-stream"]];
        if (match && tokens.includes("br")) {
          headers.push(["Content-Encoding", "br"]);
        }
        res.writeHead(200, headers);
        res.end(entry.body);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    assert.equal(result.code, 0, result.output);
    for (const route of GO_ROUTES) {
      const page = `${route}/index.html`;
      assert.deepEqual(stored.get(page)?.body, readFileSync(join("public", page)), page);
      assert.match(stored.get(page)?.contentType, /^text\/html\b/, page);
    }
    assert.ok(stored.get(ENGINE_REL)?.body.equals(BR_WASM), "engine must be uploaded brotli-compressed");
    assert.equal(stored.get(ENGINE_REL)?.contentType, "application/wasm");
    assert.equal(cdnRequests.length, 1);
    assert.equal(cdnRequests[0].url, `/${ENGINE_REL}`);
    const sentTokens = acceptTokens({ headers: { "accept-encoding": cdnRequests[0].acceptEncoding } });
    assert.ok(sentTokens.includes("gzip") && sentTokens.includes("br"), `unexpected Accept-Encoding: ${cdnRequests[0].acceptEncoding}`);

    const enginePutIdx = events.indexOf(`put:${ENGINE_REL}`);
    const cdnCheckIdx = events.indexOf(`cdn:/${ENGINE_REL}`);
    const htmlPutIdx = events.indexOf("put:index.html");
    const purgeIdx = events.indexOf("purge");
    assert.ok(enginePutIdx !== -1 && enginePutIdx < cdnCheckIdx, `engine must upload before CDN check: ${events}`);
    assert.ok(cdnCheckIdx < htmlPutIdx, `CDN check must run before HTML upload: ${events}`);
    assert.ok(htmlPutIdx < purgeIdx, `purge must run after HTML upload: ${events}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("upload stops before HTML and purge when CDN gzips requests that advertise gzip", async () => {
  const root = mkdtempSync(join(tmpdir(), "deploy-site-"));
  try {
    makeFixtureTree(root);
    const stored = new Map();
    const uploaded = [];
    let purged = false;

    const result = await runWorkflowPython("Upload to BunnyCDN and purge", root, async (req, res) => {
      const host = req.headers.host;
      if (host === "api.bunny.net" && req.method === "GET" && req.url === "/storagezone/1616378") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ Name: "sidereon-zone", Password: "secret" }));
        return;
      }
      if (host === "ny.storage.bunnycdn.com" && req.method === "PUT") {
        const body = await readBody(req);
        const rel = req.url.replace(/^\/sidereon-zone\//, "");
        stored.set(rel, body);
        uploaded.push(rel);
        res.writeHead(201);
        res.end();
        return;
      }
      if (host === "api.bunny.net" && req.method === "POST" && req.url === "/pullzone/6071487/purgeCache") {
        await readBody(req);
        purged = true;
        res.writeHead(204);
        res.end();
        return;
      }
      if (host === "sidereon.dev" && req.method === "GET") {
        const rel = new URL(req.url ?? "/", "https://sidereon.dev").pathname.slice(1);
        const body = stored.get(rel);
        if (!body) {
          res.writeHead(404);
          res.end();
          return;
        }
        // Misconfigured pull zone: gzips when gzip is advertised, passes brotli through on identity.
        if (acceptTokens(req).includes("gzip")) {
          res.writeHead(200, { "Content-Type": "application/wasm", "Content-Encoding": "gzip" });
          res.end(gzipSync(body));
        } else {
          res.writeHead(200, { "Content-Type": "application/wasm", "Content-Encoding": "br" });
          res.end(body);
        }
        return;
      }
      res.writeHead(404);
      res.end();
    });

    assert.notEqual(result.code, 0, "upload should fail when CDN gzips browser requests");
    assert.equal(uploaded.includes("index.html"), false, "HTML must not be uploaded on CDN check failure");
    assert.equal(purged, false, "CDN must not be purged on CDN check failure");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("upload stops before HTML and purge when CDN returns duplicate or combined Content-Encoding headers", async () => {
  for (const [label, cdnHeaders] of [
    [
      "duplicate headers",
      [
        ["Content-Type", "application/wasm"],
        ["Content-Encoding", "br"],
        ["Content-Encoding", "gzip"],
      ],
    ],
    ["combined header", [["Content-Type", "application/wasm"], ["Content-Encoding", "br, gzip"]]],
  ]) {
    const root = mkdtempSync(join(tmpdir(), "deploy-site-"));
    try {
      makeFixtureTree(root);
      const stored = new Map();
      const uploaded = [];
      let purged = false;

      const result = await runWorkflowPython("Upload to BunnyCDN and purge", root, async (req, res) => {
        const host = req.headers.host;
        if (host === "api.bunny.net" && req.method === "GET" && req.url === "/storagezone/1616378") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ Name: "sidereon-zone", Password: "secret" }));
          return;
        }
        if (host === "ny.storage.bunnycdn.com" && req.method === "PUT") {
          const body = await readBody(req);
          const rel = req.url.replace(/^\/sidereon-zone\//, "");
          stored.set(rel, body);
          uploaded.push(rel);
          res.writeHead(201);
          res.end();
          return;
        }
        if (host === "api.bunny.net" && req.method === "POST" && req.url === "/pullzone/6071487/purgeCache") {
          await readBody(req);
          purged = true;
          res.writeHead(204);
          res.end();
          return;
        }
        if (host === "sidereon.dev" && req.method === "GET") {
          const rel = new URL(req.url ?? "/", "https://sidereon.dev").pathname.slice(1);
          const body = stored.get(rel);
          if (!body) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200, cdnHeaders);
          res.end(body);
          return;
        }
        res.writeHead(404);
        res.end();
      });

      assert.notEqual(result.code, 0, `upload should fail for ${label}`);
      assert.equal(uploaded.includes("index.html"), false, `HTML must not be uploaded for ${label}`);
      assert.equal(purged, false, `CDN must not be purged for ${label}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("post-purge wait requests dist-br files with browser Accept-Encoding and keeps identity for dist files", async () => {
  const root = mkdtempSync(join(tmpdir(), "deploy-site-"));
  try {
    makeFixtureTree(root);
    const seen = new Map();

    const result = await runWorkflowPython("Wait for every uploaded file on the CDN", root, (req, res) => {
      if (req.headers.host !== "sidereon.dev" || req.method !== "GET") {
        res.writeHead(404);
        res.end();
        return;
      }
      const rel = (req.url ?? "/").slice(1);
      seen.set(rel, req.headers["accept-encoding"]);
      if (rel === ENGINE_REL) {
        const tokens = acceptTokens(req);
        if (tokens.includes("gzip") && tokens.includes("br")) {
          res.writeHead(200, [["Content-Type", "application/wasm"], ["Content-Encoding", "br"]]);
          res.end(BR_WASM);
        } else {
          res.writeHead(200, { "Content-Type": "application/wasm" });
          res.end(RAW_WASM);
        }
        return;
      }
      if (rel === "index.html") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(INDEX_HTML);
        return;
      }
      if (rel === "assets/index-test1234.js") {
        res.writeHead(200, { "Content-Type": "text/javascript" });
        res.end(INDEX_JS);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    assert.equal(result.code, 0, result.output);
    const engineTokens = acceptTokens({ headers: { "accept-encoding": seen.get(ENGINE_REL) } });
    assert.ok(engineTokens.includes("gzip") && engineTokens.includes("br"), `engine Accept-Encoding: ${seen.get(ENGINE_REL)}`);
    assert.equal(seen.get("index.html"), "identity");
    assert.equal(seen.get("assets/index-test1234.js"), "identity");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("post-purge wait rejects dist-br files served without a single Content-Encoding: br header", async () => {
  for (const [label, headers] of [
    ["missing Content-Encoding", [["Content-Type", "application/wasm"]]],
    [
      "duplicate Content-Encoding",
      [
        ["Content-Type", "application/wasm"],
        ["Content-Encoding", "br"],
        ["Content-Encoding", "gzip"],
      ],
    ],
    ["combined Content-Encoding", [["Content-Type", "application/wasm"], ["Content-Encoding", "br, gzip"]]],
  ]) {
    const root = mkdtempSync(join(tmpdir(), "deploy-site-"));
    try {
      makeFixtureTree(root);

      const result = await runWorkflowPython("Wait for every uploaded file on the CDN", root, (req, res) => {
        if (req.headers.host !== "sidereon.dev" || req.method !== "GET") {
          res.writeHead(404);
          res.end();
          return;
        }
        const rel = (req.url ?? "/").slice(1);
        if (rel === ENGINE_REL) {
          res.writeHead(200, headers);
          res.end(BR_WASM);
          return;
        }
        if (rel === "index.html") {
          res.writeHead(200, { "Content-Type": "text/html" });
          res.end(INDEX_HTML);
          return;
        }
        if (rel === "assets/index-test1234.js") {
          res.writeHead(200, { "Content-Type": "text/javascript" });
          res.end(INDEX_JS);
          return;
        }
        res.writeHead(404);
        res.end();
      });

      assert.notEqual(result.code, 0, `wait step should fail for ${label}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
