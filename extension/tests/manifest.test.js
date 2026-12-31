// Checks manifest.json against the Manifest V3 rules (User Story 2.1.1, AB#470, Task 504).
// Run from the repo root:  node --test extension/tests/   (or `npm test` inside extension/)
//
// Chrome refuses or warns about a manifest with MV2 keys, missing files or remote code. These
// checks catch that here, before anyone loads the folder unpacked.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Sites = require("../moodle_sites.js");

const EXTENSION_DIR = path.join(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(EXTENSION_DIR, "manifest.json"), "utf8"));
const exists = (file) => fs.existsSync(path.join(EXTENSION_DIR, file));

test("manifest_version is 3, with a name, a version and a description", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.name && manifest.name.length <= 75, "name is required, at most 75 characters");
  assert.match(manifest.version, /^\d+(\.\d+){0,3}$/, "version is 1-4 dot-separated numbers");
  assert.ok(manifest.description && manifest.description.length <= 132, "description at most 132 characters");
});

test("the required permissions are declared: storage, scripting", () => {
  for (const permission of ["storage", "scripting"]) {
    assert.ok(manifest.permissions.includes(permission), `missing permission: ${permission}`);
  }
});

// The Chrome Web Store refuses permissions an extension doesn't need (AB#666). activeTab adds nothing to
// host_permissions here: the extension runs only on Moodle and on the dashboard.
test("no permission the code doesn't use: activeTab", () => {
  assert.ok(!manifest.permissions.includes("activeTab"));
});

test("the icons the Chrome Web Store needs exist, in the size they say (AB#666)", () => {
  assert.deepEqual(Object.keys(manifest.icons), ["16", "32", "48", "128"]);
  for (const [size, file] of [...Object.entries(manifest.icons), ...Object.entries(manifest.action.default_icon)]) {
    const png = fs.readFileSync(path.join(EXTENSION_DIR, file));
    assert.equal(png.toString("latin1", 1, 4), "PNG", file);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [Number(size), Number(size)], file);
  }
});

test("every chrome.* API the code calls has its permission, and no permission is listed twice", () => {
  // The APIs that need a permission, and the permission each one needs.
  const needs = { alarms: "alarms", cookies: "cookies", storage: "storage", webNavigation: "webNavigation", scripting: "scripting" };
  const code = fs
    .readdirSync(EXTENSION_DIR)
    .filter((f) => f.endsWith(".js"))
    .map((f) => fs.readFileSync(path.join(EXTENSION_DIR, f), "utf8"))
    .join("\n");
  for (const [api, permission] of Object.entries(needs)) {
    if (code.includes(`chrome.${api}.`)) {
      assert.ok(manifest.permissions.includes(permission), `chrome.${api} is used but "${permission}" is not declared`);
    }
  }
  assert.equal(new Set(manifest.permissions).size, manifest.permissions.length);
});

test("host permissions are in host_permissions (MV3), not mixed into permissions", () => {
  assert.ok(Array.isArray(manifest.host_permissions) && manifest.host_permissions.length > 0);
  assert.ok(manifest.host_permissions.some((p) => p.includes("moodle.jct.ac.il")));
  for (const p of manifest.permissions) assert.doesNotMatch(p, /:\/\/|<all_urls>/, `host pattern in permissions: ${p}`);
});

test("no Manifest V2 keys", () => {
  for (const key of ["browser_action", "page_action"]) {
    assert.equal(manifest[key], undefined, `MV2 key: ${key}`);
  }
  assert.equal(manifest.background.scripts, undefined, "MV3 uses background.service_worker, not scripts");
  assert.equal(manifest.background.persistent, undefined, "MV3 service workers can't be persistent");
  if (manifest.content_security_policy !== undefined) {
    assert.equal(typeof manifest.content_security_policy, "object", "MV3 CSP is an object, not a string");
  }
});

test("the background is a module service worker, and its file exists", () => {
  assert.equal(manifest.background.type, "module");
  assert.ok(exists(manifest.background.service_worker), manifest.background.service_worker);
});

test("every file the manifest points to exists", () => {
  assert.ok(exists(manifest.action.default_popup), manifest.action.default_popup);
  for (const file of Sites.CONTENT_SCRIPTS) assert.ok(exists(file), `content script missing: ${file}`);
});

test("content scripts run only from the worker (US 2.2.2), on sites the manifest allows, content.js last", () => {
  assert.equal(manifest.content_scripts, undefined);
  assert.deepEqual(Sites.MOODLE_HOSTS, ["moodle.jct.ac.il"]);
  for (const pattern of Sites.MATCH_PATTERNS) assert.ok(manifest.host_permissions.includes(pattern), pattern);
  assert.equal(Sites.CONTENT_SCRIPTS.at(-1), "content.js");
});

test("the popup loads only local scripts (no remote code in MV3), popup.js last", () => {
  const html = fs.readFileSync(path.join(EXTENSION_DIR, manifest.action.default_popup), "utf8");
  const scripts = [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(scripts.at(-1), "popup.js");
  for (const src of scripts) {
    assert.doesNotMatch(src, /^(https?:)?\/\//, `remote script: ${src}`);
    assert.ok(exists(src), src);
  }
  assert.doesNotMatch(html, /<script(?![^>]*src=)[^>]*>\s*\S/, "inline scripts are blocked by the MV3 CSP");
});

test("the dashboard's pages are allowed, for the bridge of US 2.2.5, and the bridge's files exist", () => {
  for (const origin of ["http://localhost:3000", "http://localhost:5173"]) {
    assert.ok(manifest.host_permissions.includes(`${origin}/*`), origin);
  }
  for (const file of ["messages.js", "dashboard_bridge.js"]) assert.ok(exists(file), file);
});
