// The login token encrypted at rest (User Story 2.4.3, AB#484, Tasks 494 and 497).
// Run from the repo root:  node --test extension/tests/   (or `npm test` inside extension/)
//
// secure_storage.js with Node's Web Crypto and an in-memory key store (Chrome keeps the key in
// the extension's IndexedDB). The popup side is in popup.test.js, the background side in
// storage_isolation.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const S = require("../secure_storage.js");

// Shaped like a Supabase access token. Built from parts so the secret scanner (Gitleaks) does not take it for one.
const TOKEN = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJzdHVkZW50LTEyMyJ9", "c2lnbmF0dXJlLWJ5dGVz"].join(".");

function memoryArea(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async get(keys) {
      return Object.fromEntries([].concat(keys).filter((k) => k in data).map((k) => [k, structuredClone(data[k])]));
    },
    async set(items) {
      Object.assign(data, structuredClone(items));
    },
    async remove(keys) {
      for (const k of [].concat(keys)) delete data[k];
    },
  };
}

function setup(initial) {
  const storage = memoryArea(initial);
  const keyStore = S.memoryKeyStore();
  const make = () => S.createSecureStorage({ storage, keyStore, webCrypto: webcrypto });
  return { storage, keyStore, secrets: make(), make };
}

const SEALED = S.storageKey("jwtToken");

test("a secret comes back as it was saved", async () => {
  const { secrets } = setup();
  await secrets.setSecret("jwtToken", TOKEN);
  assert.equal(await secrets.getSecret("jwtToken"), TOKEN);
  assert.equal(await secrets.hasSecret("jwtToken"), true);
});

test("storage holds only ciphertext: no part of the token, no plain-text key", async () => {
  const { storage, secrets } = setup();
  await secrets.setSecret("jwtToken", TOKEN);
  assert.deepEqual(Object.keys(storage.data), [SEALED]);
  const sealed = storage.data[SEALED];
  assert.equal(sealed.v, S.FORMAT_VERSION);
  const text = JSON.stringify(storage.data);
  for (const part of TOKEN.split(".")) assert.ok(!text.includes(part), `"${part}" is readable in storage`);
  assert.ok(!text.includes(Buffer.from(TOKEN).toString("base64")), "not just base64 of the token");
});

test("every write uses a new IV, so the same token never looks the same twice", async () => {
  const { storage, secrets } = setup();
  await secrets.setSecret("jwtToken", TOKEN);
  const first = storage.data[SEALED];
  await secrets.setSecret("jwtToken", TOKEN);
  const second = storage.data[SEALED];
  assert.notEqual(first.iv, second.iv);
  assert.notEqual(first.data, second.data);
  assert.equal(Buffer.from(first.iv, "base64").length, 12, "96-bit IV, as AES-GCM expects");
});

test("the key is AES-GCM 256, not extractable, and lives in the key store, not in chrome.storage", async () => {
  const { storage, keyStore, secrets } = setup();
  await secrets.setSecret("jwtToken", TOKEN);
  const key = keyStore.keys.get(S.KEY_ID);
  assert.ok(key, "the key is in the key store");
  assert.equal(key.algorithm.name, "AES-GCM");
  assert.equal(key.algorithm.length, 256);
  assert.equal(key.extractable, false);
  await assert.rejects(webcrypto.subtle.exportKey("raw", key), "nobody can read the key's bytes");
  assert.ok(!JSON.stringify(storage.data).includes("AES"), "nothing about the key in chrome.storage");
});

test("the key is made once and reused, also by a second page opened at the same moment", async () => {
  const { keyStore, make } = setup();
  const popup = make();
  const worker = make();
  await Promise.all([popup.setSecret("a", "1"), worker.setSecret("b", "2")]);
  assert.equal(keyStore.keys.size, 1);
  assert.equal(await worker.getSecret("a"), "1");
  assert.equal(await popup.getSecret("b"), "2");
});

test("a value copied under another name does not decrypt (the name is bound to it)", async () => {
  const { storage, secrets } = setup();
  await secrets.setSecret("jwtToken", TOKEN);
  storage.data[S.storageKey("other")] = storage.data[SEALED];
  assert.equal(await secrets.getSecret("other"), null);
});

test("a changed value is not trusted: it reads as no token and is removed", async () => {
  const { storage, secrets } = setup();
  await secrets.setSecret("jwtToken", TOKEN);
  const bytes = Buffer.from(storage.data[SEALED].data, "base64");
  bytes[0] ^= 1;
  storage.data[SEALED] = { ...storage.data[SEALED], data: bytes.toString("base64") };
  assert.equal(await secrets.getSecret("jwtToken"), null);
  assert.ok(!(SEALED in storage.data));
});

test("a lost key (browser data cleared) reads as no token, so the student pastes it again", async () => {
  const { storage, secrets } = setup();
  await secrets.setSecret("jwtToken", TOKEN);
  const fresh = S.createSecureStorage({ storage, keyStore: S.memoryKeyStore(), webCrypto: webcrypto });
  assert.equal(await fresh.getSecret("jwtToken"), null);
  assert.equal(await fresh.hasSecret("jwtToken"), false);
});

test("a key store that fails once does not delete the token: the error is thrown, and the next read works", async () => {
  const { storage, keyStore, secrets, make } = setup();
  await secrets.setSecret("jwtToken", TOKEN);
  const before = structuredClone(storage.data);
  const get = keyStore.get;
  keyStore.get = async () => {
    keyStore.get = get; // only the first read fails
    throw new Error("IndexedDB is locked");
  };
  const woken = make(); // a worker that just started: the key is not in its memory yet
  await assert.rejects(woken.getSecret("jwtToken"), /IndexedDB is locked/);
  assert.deepEqual(storage.data, before, "the encrypted token is still there");
  assert.equal(await woken.getSecret("jwtToken"), TOKEN);
});

test("a malformed stored value reads as no token", async () => {
  for (const bad of [{ v: 99, iv: "AAAA", data: "AAAA" }, { v: 1 }, "plain", 42]) {
    const { secrets } = setup({ [SEALED]: bad });
    assert.equal(await secrets.getSecret("jwtToken"), null, JSON.stringify(bad));
  }
});

test("a plain-text token from an older version is encrypted and the plain copy deleted", async () => {
  const { storage, secrets } = setup({ jwtToken: TOKEN, syncStatus: "CONNECTED" });
  await secrets.migrate();
  assert.ok(!("jwtToken" in storage.data));
  assert.ok(storage.data[SEALED]);
  assert.equal(storage.data.syncStatus, "CONNECTED", "other keys are left alone");
  assert.equal(await secrets.getSecret("jwtToken"), TOKEN);
});

test("an empty or null plain-text token from an older version is just removed", async () => {
  for (const legacy of ["", null]) {
    const { storage, secrets } = setup({ jwtToken: legacy });
    assert.equal(await secrets.getSecret("jwtToken"), null);
    assert.ok(!("jwtToken" in storage.data));
  }
});

test("saving an empty value deletes the secret", async () => {
  const { storage, secrets } = setup();
  await secrets.setSecret("jwtToken", TOKEN);
  await secrets.setSecret("jwtToken", "");
  assert.deepEqual(storage.data, {});
  assert.equal(await secrets.getSecret("jwtToken"), null);
});

test("without IndexedDB the default key store fails clearly instead of keeping the key elsewhere", async () => {
  const keyStore = S.idbKeyStore(undefined);
  await assert.rejects(keyStore.get(S.KEY_ID), /IndexedDB/);
  const secrets = S.createSecureStorage({ storage: memoryArea(), keyStore, webCrypto: webcrypto });
  await assert.rejects(secrets.setSecret("jwtToken", TOKEN), /IndexedDB/);
});
