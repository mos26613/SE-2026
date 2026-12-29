// The extension a student downloads from the site, as one zip (Task AB#666).
//
//   node scripts/package.mjs --api https://<site>/api --dashboard https://<site> --out task-hub-extension.zip
//
// It holds only what Chrome loads (no tests, no package.json), with the site's addresses written into
// config.js, and manifest.json's host_permissions set to Moodle and that site. The repository itself keeps
// the addresses of a developer's computer. The dashboard's Docker image runs this at build time and serves
// the zip at /task-hub-extension.zip (frontend/Dockerfile), so the zip always matches its site.
//
// Node only, no packages: the zip is written here (deflate from node:zlib). The same input gives the same
// bytes, so a rebuilt image does not change the download for nothing.
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

export const EXTENSION_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Not part of the extension Chrome loads.
const LEFT_OUT = new Set(["tests", "node_modules", "scripts", "package.json", "package-lock.json", "README.md"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The checks api.js makes too: https, or http on this computer. Returns the URL, or throws. */
function address(value, name) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`--${name} is not an address: ${value}`);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname))) {
    throw new Error(`--${name} must be https:// (http:// only for localhost): ${value}`);
  }
  return url;
}

/** config.js with these addresses, and no second dashboard address. */
export function configFor(text, { api, dashboard }) {
  const set = (source, key, value) => {
    const line = new RegExp(`^(\\s*${key}: )"[^"]*",$`, "m");
    if (!line.test(source)) throw new Error(`config.js has no ${key} line: update scripts/package.mjs`);
    return source.replace(line, `$1${JSON.stringify(value)},`);
  };
  return set(set(set(text, "apiUrl", api), "dashboardUrl", dashboard), "devDashboardUrl", "");
}

/** manifest.json with host_permissions for Moodle and this site only (no localhost unless the site is). */
export function manifestFor(text, { api, dashboard }) {
  const manifest = JSON.parse(text);
  const others = manifest.host_permissions.filter((p) => !/^https?:\/\/localhost[:/]/.test(p));
  const site = [api, dashboard].map((url) => `${new URL(url).origin}/*`);
  manifest.host_permissions = [...new Set([...others, ...site])];
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

async function files(dir, prefix = "") {
  const out = [];
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".") || (!prefix && LEFT_OUT.has(entry.name))) continue;
    const name = prefix + entry.name;
    if (entry.isDirectory()) out.push(...(await files(path.join(dir, entry.name), `${name}/`)));
    else if (entry.isFile()) out.push(name);
  }
  return out;
}

/** The extension's files for this site: [name, Buffer] pairs, in a fixed order. */
export async function extensionFiles({ api, dashboard }, dir = EXTENSION_DIR) {
  const apiUrl = address(api, "api");
  const dashboardUrl = address(dashboard, "dashboard");
  if (!apiUrl.pathname.replace(/\/$/, "").endsWith("/api")) throw new Error(`--api must end with /api: ${api}`);
  const site = { api: apiUrl.href.replace(/\/$/, ""), dashboard: dashboardUrl.origin };
  const entries = [];
  for (const name of await files(dir)) {
    let data = await readFile(path.join(dir, name));
    if (name === "config.js") data = Buffer.from(configFor(data.toString("utf8"), site));
    if (name === "manifest.json") data = Buffer.from(manifestFor(data.toString("utf8"), site));
    entries.push([name, data]);
  }
  return entries;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(data) {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A zip of [name, Buffer] pairs. Every file is dated 1 January 1980, so the bytes depend only on the files. */
export function zip(entries) {
  const DOS_TIME = 0;
  const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBytes = Buffer.from(name, "utf8");
    const packed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, packed);

    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4); // made by
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(0x0800, 8);
    head.writeUInt16LE(8, 10);
    head.writeUInt16LE(DOS_TIME, 12);
    head.writeUInt16LE(DOS_DATE, 14);
    head.writeUInt32LE(crc, 16);
    head.writeUInt32LE(packed.length, 20);
    head.writeUInt32LE(data.length, 24);
    head.writeUInt16LE(nameBytes.length, 28);
    head.writeUInt32LE(offset, 42);
    central.push(head, nameBytes);
    offset += local.length + nameBytes.length + packed.length;
  }
  const centralSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}

function option(args, name) {
  const at = args.indexOf(`--${name}`);
  if (at === -1 || !args[at + 1]) throw new Error(`Missing --${name}`);
  return args[at + 1];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const site = { api: option(args, "api"), dashboard: option(args, "dashboard") };
    const out = option(args, "out");
    const entries = await extensionFiles(site);
    await writeFile(out, zip(entries));
    console.log(`${out}: ${entries.length} files, for ${site.api}`);
  } catch (error) {
    console.error(`package.mjs: ${error.message}`);
    process.exit(1);
  }
}
