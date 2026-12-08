// Secrets kept encrypted in chrome.storage.local (User Story 2.4.3, AB#484, Task 494).
//
// chrome.storage.local is a plain file in the Chrome profile: anything that can read the profile
// folder, or an extension page with a bug, sees what is in it. So a secret (today: the student's
// Task Hub login token) is never written there as text:
//   - it is encrypted with AES-GCM (Web Crypto), with a fresh random IV for every write;
//   - the key is created by the extension, is NOT extractable (no code can read its bytes, only ask
//     Web Crypto to use it), and is kept in the extension's own IndexedDB, not in chrome.storage;
//   - the secret's name is bound to the ciphertext (AES-GCM additional data), so an encrypted value
//     copied under another name does not decrypt.
// What is stored:  "secret:jwtToken": { v: 1, iv: "<base64>", data: "<base64>" }
//
// A value that cannot be decrypted (the key was deleted with the browser data, or the value was
// changed) is removed and read as "no secret": the student pastes the token again, as on a new install.
// A key store that cannot be read right now is different: that is an error, and nothing is removed.
//
// Only extension pages and the service worker load this file (popup.html, background.js), never the
// content scripts on Moodle pages (Task 496). No chrome.* calls here: storage, the key store and
// Web Crypto are passed in, so tests/secure_storage.test.js runs it in Node.
(function (root) {
  const PREFIX = "secret:";
  const FORMAT_VERSION = 1;
  const KEY_ID = "aes-gcm-v1";
  const DB_NAME = "taskhub-keys";
  const DB_STORE = "keys";
  // The secrets the extension has. A plain-text value under one of these names (from a version
  // before US 2.4.3) is encrypted and the plain one deleted, by migrate() or the first getSecret().
  const SECRET_NAMES = ["jwtToken"];

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  function toBase64(bytes) {
    let text = "";
    for (const b of new Uint8Array(bytes)) text += String.fromCharCode(b);
    return btoa(text);
  }

  function fromBase64(text) {
    const raw = atob(text);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }

  function promised(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  // The key store used in Chrome: one IndexedDB database of the extension's own origin
  // (chrome-extension://<id>). A CryptoKey is saved as-is (structured clone) and stays non-extractable.
  function idbKeyStore(indexedDB = root.indexedDB) {
    let opened = null;
    function open() {
      if (!indexedDB) return Promise.reject(new Error("IndexedDB is not available"));
      if (!opened) {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(DB_STORE);
        opened = promised(request).catch((error) => {
          opened = null;
          throw error;
        });
      }
      return opened;
    }
    return {
      async get(id) {
        const db = await open();
        return promised(db.transaction(DB_STORE, "readonly").objectStore(DB_STORE).get(id));
      },
      // Saves `key` unless a key is already there, and returns the one that is kept. get and add run
      // in one transaction, so the popup and the worker creating a key at the same moment agree on one.
      async putIfAbsent(id, key) {
        const db = await open();
        const store = db.transaction(DB_STORE, "readwrite").objectStore(DB_STORE);
        const existing = await promised(store.get(id));
        if (existing) return existing;
        await promised(store.add(key, id));
        return key;
      },
      async remove(id) {
        const db = await open();
        await promised(db.transaction(DB_STORE, "readwrite").objectStore(DB_STORE).delete(id));
      },
    };
  }

  // A key store that lives only in memory. For tests (and the Node harness): Chrome always uses IndexedDB.
  function memoryKeyStore() {
    const keys = new Map();
    return {
      keys,
      async get(id) {
        return keys.get(id);
      },
      async putIfAbsent(id, key) {
        if (!keys.has(id)) keys.set(id, key);
        return keys.get(id);
      },
      async remove(id) {
        keys.delete(id);
      },
    };
  }

  //   storage   chrome.storage.local (get / set / remove)
  //   keyStore  where the AES key lives (default: the extension's IndexedDB)
  //   webCrypto Web Crypto (default: the global `crypto`)
  // root.TaskHubKeyStore replaces the default key store: the Node test harness sets it, Chrome never does.
  function createSecureStorage({ storage, keyStore, webCrypto } = {}) {
    const cryptoApi = webCrypto || root.crypto;
    const crypto = cryptoApi && cryptoApi.subtle;
    const keys = keyStore || root.TaskHubKeyStore || idbKeyStore();
    if (!storage) throw new Error("secure storage needs a storage area");
    if (!crypto) throw new Error("Web Crypto is not available");

    let keyPromise = null;
    function getKey() {
      if (!keyPromise) {
        keyPromise = (async () => {
          const existing = await keys.get(KEY_ID);
          if (existing) return existing;
          const fresh = await crypto.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
          return keys.putIfAbsent(KEY_ID, fresh);
        })().catch((error) => {
          keyPromise = null; // try again next time
          throw error;
        });
      }
      return keyPromise;
    }

    async function encrypt(name, value) {
      const iv = cryptoApi.getRandomValues(new Uint8Array(12)); // a new IV for every write
      const data = await crypto.encrypt(
        { name: "AES-GCM", iv, additionalData: encoder.encode(name) },
        await getKey(),
        encoder.encode(value)
      );
      return { v: FORMAT_VERSION, iv: toBase64(iv), data: toBase64(data) };
    }

    async function decrypt(name, sealed) {
      if (!sealed || sealed.v !== FORMAT_VERSION || typeof sealed.iv !== "string" || typeof sealed.data !== "string") {
        return null;
      }
      // Outside the try: a key store that fails for a moment (IndexedDB locked, the worker waking up)
      // says nothing about the value, so the error is thrown and the stored secret is kept.
      const key = await getKey();
      try {
        const plain = await crypto.decrypt(
          { name: "AES-GCM", iv: fromBase64(sealed.iv), additionalData: encoder.encode(name) },
          key,
          fromBase64(sealed.data)
        );
        return decoder.decode(plain);
      } catch {
        return null;
      }
    }

    async function removeKeys(list) {
      if (typeof storage.remove === "function") await storage.remove(list);
      else await storage.set(Object.fromEntries(list.map((k) => [k, null])));
    }

    // Saves `value` encrypted. An empty value deletes the secret. Any plain-text copy is deleted too.
    async function setSecret(name, value) {
      if (value === null || value === undefined || value === "") {
        await removeKeys([PREFIX + name, name]);
        return;
      }
      await storage.set({ [PREFIX + name]: await encrypt(name, String(value)) });
      await removeKeys([name]);
    }

    // The secret as text, or null when there is none or it cannot be decrypted.
    // Throws when the key store fails: the secret stays, and the next call tries again.
    async function getSecret(name) {
      const stored = await storage.get([PREFIX + name, name]);
      const sealed = stored[PREFIX + name];
      if (sealed) {
        const value = await decrypt(name, sealed);
        if (value !== null) return value;
        await removeKeys([PREFIX + name]); // unreadable: drop it, the student pastes the token again
      }
      const legacy = stored[name];
      if (typeof legacy === "string" && legacy !== "") {
        await setSecret(name, legacy); // written by a version before US 2.4.3
        return legacy;
      }
      if (legacy !== undefined) await removeKeys([name]);
      return null;
    }

    async function hasSecret(name) {
      return (await getSecret(name)) !== null;
    }

    // Encrypts every plain-text secret left by an older version (run when the extension starts or updates).
    async function migrate(names = SECRET_NAMES) {
      for (const name of names) await getSecret(name);
    }

    return { setSecret, getSecret, hasSecret, migrate };
  }

  const api = {
    PREFIX, FORMAT_VERSION, KEY_ID, DB_NAME, SECRET_NAMES,
    createSecureStorage, idbKeyStore, memoryKeyStore,
    storageKey: (name) => PREFIX + name,
  };
  root.TaskHubSecureStorage = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
