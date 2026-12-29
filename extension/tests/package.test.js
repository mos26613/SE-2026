// The extension downloaded from the site (Task AB#666): scripts/package.mjs.
// The zip has only what Chrome loads, with the site's addresses, and works the same on every build.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { inflateRawSync } = require("node:zlib");

const SITE = { api: "https://hub.example.com/api", dashboard: "https://hub.example.com" };
const load = () => import("../scripts/package.mjs");

/** The files in a zip: name -> Buffer, read from its central directory. */
function unzip(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const files = new Map();
  for (let i = 0; i < count; i++) {
    assert.equal(buffer.readUInt32LE(at), 0x02014b50);
    const size = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
    const start = local + 30 + buffer.readUInt16LE(local + 26);
    files.set(name, inflateRawSync(buffer.subarray(start, start + size)));
    at += 46 + nameLength;
  }
  return files;
}

/** What config.js sets, run as Chrome runs it. */
function configOf(text) {
  const sandbox = {};
  vm.runInNewContext(text, { globalThis: sandbox, URL });
  return sandbox.TaskHubConfig;
}

test("the zip has what Chrome loads, and no tests or packages", async () => {
  const { extensionFiles, zip } = await load();
  const files = unzip(zip(await extensionFiles(SITE)));
  const names = [...files.keys()];
  for (const name of ["manifest.json", "background.js", "config.js", "popup.html", "popup.js", "icons/icon-128.png"]) {
    assert.ok(names.includes(name), name);
  }
  assert.ok(!names.some((n) => /^(tests|node_modules|scripts)\/|^package(-lock)?\.json$|^README\.md$/.test(n)), names.join());
  // Every file the manifest and popup.html name is in the zip.
  const manifest = JSON.parse(files.get("manifest.json"));
  assert.ok(names.includes(manifest.background.service_worker));
  for (const src of files.get("popup.html").toString().matchAll(/<script[^>]*src="([^"]+)"/g)) assert.ok(names.includes(src[1]), src[1]);
  for (const icon of Object.values(manifest.icons)) assert.ok(names.includes(icon), icon);
  // Unchanged files are byte for byte the repository's.
  assert.deepEqual(files.get("background.js"), fs.readFileSync(path.join(__dirname, "..", "background.js")));
});

test("the zip talks to the site: config.js and host_permissions", async () => {
  const { extensionFiles, zip } = await load();
  const files = unzip(zip(await extensionFiles(SITE)));
  const config = configOf(files.get("config.js").toString());
  assert.equal(config.apiUrl, "https://hub.example.com/api");
  assert.equal(config.dashboardUrl, "https://hub.example.com");
  assert.equal(config.devDashboardUrl, "");
  assert.deepEqual([...config.dashboardOrigins], ["https://hub.example.com"]);
  const manifest = JSON.parse(files.get("manifest.json"));
  assert.deepEqual(manifest.host_permissions, ["*://moodle.jct.ac.il/*", "https://hub.example.com/*"]);
});

test("the repository itself keeps a developer's addresses", () => {
  const config = configOf(fs.readFileSync(path.join(__dirname, "..", "config.js"), "utf8"));
  assert.equal(config.apiUrl, "http://localhost:8000/api");
  assert.deepEqual([...config.dashboardOrigins], ["http://localhost:3000", "http://localhost:5173"]);
});

test("a site on this computer (docker compose) keeps its localhost addresses", async () => {
  const { manifestFor } = await load();
  const text = fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8");
  const manifest = JSON.parse(manifestFor(text, { api: "http://localhost:8000/api", dashboard: "http://localhost:3000" }));
  assert.deepEqual(manifest.host_permissions, ["*://moodle.jct.ac.il/*", "http://localhost:8000/*", "http://localhost:3000/*"]);
});

test("the same files give the same zip", async () => {
  const { extensionFiles, zip } = await load();
  assert.deepEqual(zip(await extensionFiles(SITE)), zip(await extensionFiles(SITE)));
});

test("an address that is not https, or an API without /api, is refused", async () => {
  const { extensionFiles } = await load();
  await assert.rejects(extensionFiles({ ...SITE, api: "http://hub.example.com/api" }), /https/);
  await assert.rejects(extensionFiles({ ...SITE, dashboard: "not an address" }), /not an address/);
  await assert.rejects(extensionFiles({ ...SITE, api: "https://hub.example.com" }), /end with \/api/);
});

test("a config.js without the expected lines stops the packaging", async () => {
  const { configFor } = await load();
  assert.throws(() => configFor("const x = 1;", SITE), /no apiUrl line/);
});
