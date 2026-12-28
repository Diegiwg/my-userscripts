// ==UserScript==
// @name         WhatsApp Account Switcher
// @namespace    https://github.com/Diegiwg/my-userscripts
// @version      1.1.0
// @description  Save multiple WhatsApp Web accounts and switch between them in one click, with encrypted local session and chat-cache snapshots. Optional passphrase protection.
// @author       Diegiwg
// @match        https://web.whatsapp.com/*
// @icon         https://web.whatsapp.com/favicon.ico
// @license      MIT
// @updateURL    https://raw.githubusercontent.com/Diegiwg/my-userscripts/main/whatsapp/whatsapp-account-switcher.user.js
// @downloadURL  https://raw.githubusercontent.com/Diegiwg/my-userscripts/main/whatsapp/whatsapp-account-switcher.user.js
// @grant        none
// @run-at       document-start
// @noframes
// ==/UserScript==

// Everything stays local in the browser's origin storage and in a private
// IndexedDB vault. No external requests, analytics, or credential collection.
(() => {
  'use strict';

  const CONFIG = {
    vaultDb: 'was-switcher-vault',
    vaultVersion: 1,
    switchFlagKey: 'WASW_SWITCHING',
    toastKey: 'WASW_TOAST',
    // Tab-session cache of the unwrapped vault key (cleared on Lock/tab close).
    sessionVaultKey: 'WASW_VAULT_SESSION',
    channelName: 'was-switch',
    kdfIterations: 600000,
    minPassphraseLength: 8,
    toastMs: 3400,
    refreshIntervalMs: 300000,
    minCaptureIntervalMs: 60000,
    loginWaitMs: 60000,
    // Fallback list when indexedDB.databases() is unavailable.
    knownDbs: [
      'wawc', 'wawc_db_enc', 'model-storage', 'signal-storage',
      'status-storage', 'worker-storage', 'fts-storage', 'jobs-storage',
      'lru-media-storage-idb', 'offd-storage', 'persisted_queues',
    ],
    // The vault is never snapshotted or cleared.
    neverTouchDbs: new Set(['was-switcher-vault']),
    // Derived caches: cleared on switch so they rebuild for the new account,
    // but not duplicated in the vault.
    derivedDbs: new Set(['fts-storage', 'lru-media-storage-idb']),
    // Diagnostic/localization data is not account-specific.
    excludeStores: new Set(['logs', 'l10n']),
    staleWarningDays: 14,
  };

  // ------------------------------------------------------------------
  // Generic IndexedDB helpers
  // ------------------------------------------------------------------
  function req(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function txDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  }

  // Opening without a version never triggers an upgrade, so workers holding an
  // older connection cannot block us. A hard timeout avoids hanging forever.
  function openDb(name, version) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(arg);
      };
      const timer = setTimeout(
        () => done(reject, new Error(`Timed out opening IndexedDB "${name}". Close other WhatsApp tabs and retry.`)),
        15000
      );
      try {
        const r = version == null ? indexedDB.open(name) : indexedDB.open(name, version);
        r.onsuccess = () => done(resolve, r.result);
        r.onerror = () => done(reject, r.error || new Error(`Could not open IndexedDB "${name}".`));
        r.onblocked = () => done(reject, new Error(`IndexedDB "${name}" is blocked by another tab or worker.`));
      } catch (e) {
        done(reject, e);
      }
    });
  }

  async function listDbNames() {
    if (typeof indexedDB.databases === 'function') {
      const list = await indexedDB.databases();
      return list.map(d => d.name).filter(Boolean);
    }
    return CONFIG.knownDbs.slice();
  }

  function readStoreEntries(store) {
    // Both requests are queued synchronously in one readonly transaction so
    // getAllKeys() and getAll() return matching key/value pairs in key order.
    return Promise.all([req(store.getAllKeys()), req(store.getAll())]).then(([keys, values]) =>
      keys.map((key, i) => ({ key, value: values[i] }))
    );
  }

  function writeStoreEntries(store, entries) {
    store.clear();
    // In-line keys (keyPath) reject the optional key argument with DataError.
    const inline = store.keyPath != null;
    for (const entry of entries || []) {
      if (inline) store.put(entry.value);
      else store.put(entry.value, entry.key);
    }
  }

  // ------------------------------------------------------------------
  // Vault (AES-GCM encrypted serializable snapshot parts + structured clones)
  // ------------------------------------------------------------------
  let vaultPromise = null;

  function openVault() {
    if (vaultPromise) return vaultPromise;
    vaultPromise = new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(arg);
      };
      const timer = setTimeout(
        () => done(reject, new Error(`Timed out opening vault "${CONFIG.vaultDb}".`)),
        15000
      );
      try {
        const r = indexedDB.open(CONFIG.vaultDb, CONFIG.vaultVersion);
        r.onupgradeneeded = () => {
          const db = r.result;
          if (!db.objectStoreNames.contains('profiles')) db.createObjectStore('profiles', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('snapshots')) db.createObjectStore('snapshots', { keyPath: 'profileId' });
          if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
        };
        r.onsuccess = () => done(resolve, r.result);
        r.onerror = () => done(reject, r.error || new Error('Could not open the local vault.'));
        r.onblocked = () => done(reject, new Error('The local vault is blocked by another tab.'));
      } catch (e) {
        done(reject, e);
      }
    });
    return vaultPromise;
  }

  async function vaultGet(storeName, key) {
    const db = await openVault();
    const tx = db.transaction(storeName, 'readonly');
    return req(tx.objectStore(storeName).get(key));
  }

  async function vaultGetAll(storeName) {
    const db = await openVault();
    const tx = db.transaction(storeName, 'readonly');
    return req(tx.objectStore(storeName).getAll());
  }

  async function vaultPut(storeName, value) {
    const db = await openVault();
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    await txDone(tx);
    return value;
  }

  async function vaultDelete(storeName, key) {
    const db = await openVault();
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    await txDone(tx);
  }

  function toB64(bytes) {
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  }

  function fromB64(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  // ------------------------------------------------------------------
  // Vault key management: device key by default, optional passphrase wrap
  // ------------------------------------------------------------------
  // The same AES-GCM vault key encrypts serializable snapshots. Passphrase
  // mode stores that key wrapped under a PBKDF2-derived KEK; the unwrapped
  // key is cached per tab session so reloads during switches do not re-prompt.
  const VAULT_VERSION = 2;
  const VAULT_CHECK = 'was-vault-key-check';
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  let vaultMeta = null;       // passphrase config, or null for device-key mode
  let vaultKeyRaw = null;     // base64 raw vault key while unlocked
  let vaultKeyPromise = null; // imported AES-GCM CryptoKey
  let vaultReady = false;
  let authMode = null;        // null | 'unlock' | 'enable' | 'change'
  let authBusy = false;

  function isValidVaultMeta(meta) {
    return !!(meta && meta.version === VAULT_VERSION && meta.mode === 'passphrase' &&
      meta.kdf && meta.kdf.name === 'PBKDF2' && meta.kdf.hash === 'SHA-256' &&
      Number.isInteger(meta.kdf.iterations) && meta.kdf.iterations > 0 &&
      typeof meta.kdf.salt === 'string' && meta.kdf.salt &&
      meta.wrapped && typeof meta.wrapped.iv === 'string' && typeof meta.wrapped.ct === 'string' &&
      meta.check && typeof meta.check.iv === 'string' && typeof meta.check.ct === 'string');
  }

  function vaultFingerprint(meta) {
    return ['v2', meta.kdf.hash, meta.kdf.iterations, meta.kdf.salt,
      meta.wrapped.iv, meta.wrapped.ct, meta.check.iv, meta.check.ct].join('|');
  }

  function importVaultKey(rawB64) {
    return crypto.subtle.importKey('raw', fromB64(rawB64), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  }

  async function encryptBytes(key, bytes) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes);
    return { iv: toB64(iv), ct: toB64(new Uint8Array(ct)) };
  }

  async function decryptBytes(key, enc) {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(enc.iv) }, key, fromB64(enc.ct)
    );
    return new Uint8Array(plain);
  }

  async function deriveKek(passphrase, kdf) {
    const base = await crypto.subtle.importKey(
      'raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey']
    );
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: fromB64(kdf.salt), iterations: kdf.iterations, hash: kdf.hash },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
    );
  }

  async function makePassphraseMeta(rawB64, passphrase) {
    const salt = toB64(crypto.getRandomValues(new Uint8Array(16)));
    const kdf = { name: 'PBKDF2', hash: 'SHA-256', iterations: CONFIG.kdfIterations, salt };
    const kek = await deriveKek(passphrase, kdf);
    const wrapped = await encryptBytes(kek, fromB64(rawB64));
    const vaultKey = await importVaultKey(rawB64);
    const check = await encryptBytes(vaultKey, encoder.encode(VAULT_CHECK));
    return { version: VAULT_VERSION, mode: 'passphrase', kdf, wrapped, check };
  }

  async function verifyVaultKey(meta, rawB64) {
    try {
      const key = await importVaultKey(rawB64);
      const plain = await decryptBytes(key, meta.check);
      return decoder.decode(plain) === VAULT_CHECK;
    } catch (_) {
      return false;
    }
  }

  function readSessionCache() {
    try {
      const raw = sessionStorage.getItem(CONFIG.sessionVaultKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed.fp === 'string' && typeof parsed.key === 'string' ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function writeSessionCache(meta, rawB64) {
    try {
      sessionStorage.setItem(CONFIG.sessionVaultKey, JSON.stringify({
        fp: vaultFingerprint(meta), key: rawB64,
      }));
    } catch (_) { /* storage may be unavailable; unlock will be per reload */ }
  }

  function clearSessionCache() {
    try { sessionStorage.removeItem(CONFIG.sessionVaultKey); } catch (_) { /* ignore */ }
  }

  async function ensureDeviceKeyRaw() {
    const record = await vaultGet('meta', 'vaultKey');
    if (record && record.value instanceof CryptoKey) {
      let bytes;
      try {
        bytes = await crypto.subtle.exportKey('raw', record.value);
      } catch (_) {
        throw new Error('The existing device vault key cannot be wrapped. Delete it and re-save accounts.');
      }
      return toB64(new Uint8Array(bytes));
    }
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const key = await crypto.subtle.importKey(
      'raw', raw, { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']
    );
    await vaultPut('meta', { key: 'vaultKey', value: key });
    return toB64(raw);
  }

  function isPassphraseMode() {
    return !!vaultMeta;
  }

  function isLocked() {
    return !!vaultMeta && !vaultKeyRaw;
  }

  function setUnlockedVaultKey(meta, rawB64) {
    vaultKeyRaw = rawB64;
    vaultKeyPromise = importVaultKey(rawB64);
    vaultKeyPromise.catch(() => {});
    if (meta) {
      vaultMeta = meta;
      writeSessionCache(meta, rawB64);
    }
  }

  async function initVault() {
    const record = await vaultGet('meta', 'vaultMeta');
    const stored = record?.value;
    vaultMeta = isValidVaultMeta(stored) ? stored : null;
    vaultKeyRaw = null;
    vaultKeyPromise = null;
    if (!vaultMeta) {
      vaultKeyRaw = await ensureDeviceKeyRaw();
      return;
    }
    const cached = readSessionCache();
    if (cached && cached.fp === vaultFingerprint(vaultMeta) && await verifyVaultKey(vaultMeta, cached.key)) {
      setUnlockedVaultKey(vaultMeta, cached.key);
      // Clean up a device key left behind by an interrupted enable/disable.
      try { await vaultDelete('meta', 'vaultKey'); } catch (_) { /* ignore */ }
    } else {
      clearSessionCache();
    }
  }

  async function unlockVault(passphrase) {
    if (!vaultMeta) throw new Error('Passphrase protection is not enabled.');
    const kek = await deriveKek(passphrase, vaultMeta.kdf);
    let rawBytes;
    try {
      rawBytes = await decryptBytes(kek, vaultMeta.wrapped);
    } catch (_) {
      throw new Error('Incorrect passphrase.');
    }
    if (rawBytes.length !== 32) throw new Error('Vault key is corrupt.');
    const rawB64 = toB64(rawBytes);
    if (!await verifyVaultKey(vaultMeta, rawB64)) throw new Error('Vault key check failed.');
    setUnlockedVaultKey(vaultMeta, rawB64);
    try { await vaultDelete('meta', 'vaultKey'); } catch (_) { /* ignore */ }
    return rawB64;
  }

  async function enablePassphrase(passphrase) {
    if (vaultMeta) throw new Error('Passphrase protection is already enabled.');
    if (!vaultKeyRaw) throw new Error('Vault is locked.');
    const meta = await makePassphraseMeta(vaultKeyRaw, passphrase);
    // One transaction replaces the device key with the wrapped config, so
    // a crash can never leave the vault without a recoverable key.
    const db = await openVault();
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ key: 'vaultMeta', value: meta });
    tx.objectStore('meta').delete('vaultKey');
    await txDone(tx);
    setUnlockedVaultKey(meta, vaultKeyRaw);
  }

  async function changePassphrase(oldPassphrase, newPassphrase) {
    if (!vaultMeta) throw new Error('Passphrase protection is not enabled.');
    const oldKek = await deriveKek(oldPassphrase, vaultMeta.kdf);
    let rawBytes;
    try {
      rawBytes = await decryptBytes(oldKek, vaultMeta.wrapped);
    } catch (_) {
      throw new Error('Current passphrase is incorrect.');
    }
    const rawB64 = toB64(rawBytes);
    const meta = await makePassphraseMeta(rawB64, newPassphrase);
    await vaultPut('meta', { key: 'vaultMeta', value: meta });
    setUnlockedVaultKey(meta, rawB64);
  }

  async function disablePassphrase() {
    if (!vaultMeta) throw new Error('Passphrase protection is not enabled.');
    if (!vaultKeyRaw) throw new Error('Unlock the vault before disabling the passphrase.');
    const key = await crypto.subtle.importKey(
      'raw', fromB64(vaultKeyRaw), { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']
    );
    const db = await openVault();
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ key: 'vaultKey', value: key });
    tx.objectStore('meta').delete('vaultMeta');
    await txDone(tx);
    vaultMeta = null;
    clearSessionCache();
    vaultKeyPromise = importVaultKey(vaultKeyRaw);
  }

  async function resetVault() {
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const key = await crypto.subtle.importKey(
      'raw', raw, { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']
    );
    const db = await openVault();
    const tx = db.transaction(['profiles', 'snapshots', 'meta'], 'readwrite');
    tx.objectStore('profiles').clear();
    tx.objectStore('snapshots').clear();
    tx.objectStore('meta').delete('vaultMeta');
    tx.objectStore('meta').delete('activeId');
    tx.objectStore('meta').put({ key: 'vaultKey', value: key });
    await txDone(tx);
    profiles = [];
    activeId = null;
    snapshotCache.clear();
    signatureCache.clear();
    vaultMeta = null;
    vaultKeyRaw = toB64(raw);
    vaultKeyPromise = importVaultKey(vaultKeyRaw);
    clearSessionCache();
    vaultReady = false;
  }

  function lockVault() {
    if (!vaultMeta) return;
    vaultKeyRaw = null;
    vaultKeyPromise = null;
    snapshotCache.clear();
    clearSessionCache();
    vaultReady = false;
  }

  function getVaultKey() {
    if (vaultKeyPromise) return vaultKeyPromise;
    if (!vaultKeyRaw) {
      return Promise.reject(new Error('Vault is locked. Unlock it with your passphrase.'));
    }
    vaultKeyPromise = importVaultKey(vaultKeyRaw);
    return vaultKeyPromise;
  }

  async function encryptSerializable(obj) {
    const key = await getVaultKey();
    return encryptBytes(key, encoder.encode(JSON.stringify(obj)));
  }

  async function decryptSerializable(enc) {
    if (!enc || !enc.iv || !enc.ct) {
      throw new Error('Snapshot is missing encrypted web-storage data.');
    }
    const key = await getVaultKey();
    return JSON.parse(decoder.decode(await decryptBytes(key, enc)));
  }

  function estimateSize(value, depth = 0) {
    if (value == null) return 4;
    if (typeof value === 'string') return value.length * 2;
    if (typeof value === 'number' || typeof value === 'boolean') return 8;
    if (value instanceof ArrayBuffer) return value.byteLength;
    if (ArrayBuffer.isView(value)) return value.byteLength;
    if (typeof Blob !== 'undefined' && value instanceof Blob) return value.size;
    if (depth > 6) return 32;
    if (Array.isArray(value)) {
      return value.reduce((n, item) => n + estimateSize(item, depth + 1), 8);
    }
    try {
      const json = JSON.stringify(value);
      return json ? json.length * 2 : 32;
    } catch (_) {
      return 32;
    }
  }

  // ------------------------------------------------------------------
  // Site storage capture / restore
  // ------------------------------------------------------------------
  function isReservedSessionKey(key) {
    return key === CONFIG.switchFlagKey || key === CONFIG.toastKey || key === CONFIG.sessionVaultKey;
  }

  function storageEntries(storage, skip) {
    const out = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key == null || (skip && skip(key))) continue;
      out.push([key, storage.getItem(key)]);
    }
    return out;
  }

  function readCookies() {
    return document.cookie.split(';').map(s => s.trim()).filter(Boolean).map(s => {
      const i = s.indexOf('=');
      return i < 0 ? null : [s.slice(0, i), s.slice(i + 1)];
    }).filter(Boolean);
  }

  function applyWebStorage(web) {
    for (const [key, value] of web.localStorage || []) localStorage.setItem(key, value);
    for (const [key, value] of web.sessionStorage || []) {
      if (!isReservedSessionKey(key)) sessionStorage.setItem(key, value);
    }
    // WhatsApp Web only sets path=/ JS-readable cookies (e.g. wa_web_lang_pref).
    for (const [name] of readCookies()) {
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
    }
    for (const [name, value] of web.cookies || []) {
      document.cookie = `${name}=${value}; path=/`;
    }
  }

  async function readSiteDbs() {
    const names = await listDbNames();
    const dbs = [];
    for (const name of names) {
      if (CONFIG.neverTouchDbs.has(name) || CONFIG.derivedDbs.has(name)) continue;
      let db;
      try {
        db = await openDb(name);
      } catch (e) {
        console.warn('[WAS] Could not read database', name, e);
        continue;
      }
      const stores = [];
      for (const storeName of [...db.objectStoreNames]) {
        if (CONFIG.excludeStores.has(storeName)) continue;
        try {
          const tx = db.transaction(storeName, 'readonly');
          const entries = await readStoreEntries(tx.objectStore(storeName));
          stores.push({ name: storeName, entries });
        } catch (e) {
          console.warn('[WAS] Could not read store', name, storeName, e);
        }
      }
      db.close();
      dbs.push({ name, stores });
    }
    return dbs;
  }

  async function clearSiteDbs() {
    const names = await listDbNames();
    for (const name of names) {
      if (CONFIG.neverTouchDbs.has(name)) continue;
      let db;
      try {
        db = await openDb(name);
      } catch (e) {
        console.warn('[WAS] Could not clear database', name, e);
        continue;
      }
      const storeNames = [...db.objectStoreNames].filter(s => !CONFIG.excludeStores.has(s));
      if (storeNames.length) {
        const tx = db.transaction(storeNames, 'readwrite');
        for (const s of storeNames) tx.objectStore(s).clear();
        await txDone(tx);
      }
      db.close();
    }
  }

  async function restoreSiteDbs(dbs) {
    const present = new Set(await listDbNames());
    const warnings = [];
    for (const snapDb of dbs || []) {
      if (!present.has(snapDb.name) || CONFIG.neverTouchDbs.has(snapDb.name) || CONFIG.derivedDbs.has(snapDb.name)) continue;
      let db;
      try {
        db = await openDb(snapDb.name);
      } catch (e) {
        warnings.push(`${snapDb.name}: ${e.message}`);
        continue;
      }
      const currentStores = new Set([...db.objectStoreNames]);
      const wanted = (snapDb.stores || []).filter(s =>
        currentStores.has(s.name) && !CONFIG.excludeStores.has(s.name)
      );
      if (wanted.length) {
        const tx = db.transaction(wanted.map(s => s.name), 'readwrite');
        for (const s of wanted) writeStoreEntries(tx.objectStore(s.name), s.entries);
        try {
          await txDone(tx);
        } catch (e) {
          warnings.push(`${snapDb.name}: ${e.message}`);
        }
      }
      db.close();
    }
    if (warnings.length) console.warn('[WAS] Partial IndexedDB restore:', warnings);
    return warnings;
  }

  async function clearSiteStorage() {
    localStorage.clear();
    const preserved = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (key != null && isReservedSessionKey(key)) preserved.push([key, sessionStorage.getItem(key)]);
    }
    sessionStorage.clear();
    for (const [key, value] of preserved) sessionStorage.setItem(key, value);
    applyWebStorage({ cookies: [] });
    await clearSiteDbs();
  }

  async function restoreSnapshotData(snapshot) {
    const web = await decryptSerializable(snapshot.encWeb);
    await restoreSiteDbs(snapshot.dbs);
    applyWebStorage(web);
    return web;
  }

  // ------------------------------------------------------------------
  // Login detection, signatures and account identity
  // ------------------------------------------------------------------
  const LOGGED_IN_SELECTORS = [
    '[data-testid="chat-list"]',
    '[aria-label*="Chat list"]',
    '[data-testid="conversation-pane"]',
    '[aria-label*="Type a message"]',
  ];
  const LOGGED_OUT_SELECTORS = [
    'canvas[aria-label*="Scan"]',
    '[data-testid="qr-code"]',
  ];

  function isLoggedInDom() {
    if (LOGGED_OUT_SELECTORS.some(s => document.querySelector(s))) return false;
    return LOGGED_IN_SELECTORS.some(s => document.querySelector(s));
  }

  async function hasAuthInLiveStorage() {
    try {
      const db = await openDb('wawc');
      const tx = db.transaction('user', 'readonly');
      const count = await req(tx.objectStore('user').count());
      db.close();
      return count > 0;
    } catch (_) {
      return false;
    }
  }

  async function isLoggedIn() {
    return isLoggedInDom() && await hasAuthInLiveStorage();
  }

  function lsGet(web, key) {
    return (web.localStorage || []).find(([k]) => k === key)?.[1] || '';
  }

  function parseQuoted(value) {
    if (typeof value !== 'string') return null;
    try {
      const parsed = JSON.parse(value);
      return typeof parsed === 'string' ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  async function computeSignature(web, dbs) {
    const wawc = dbs.find(d => d.name === 'wawc');
    const user = wawc?.stores.find(s => s.name === 'user')?.entries || [];
    // last-wid-md (own JID) uniquely identifies the linked account; the Session
    // id and user-store keys distinguish installs/migrations.
    const raw = [
      lsGet(web, 'Session'),
      lsGet(web, 'last-wid-md'),
      lsGet(web, 'WALid'),
      findDisplayName(web, dbs) || '',
      user.map(e => String(e.key)).sort().join(','),
    ].join('|');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  }

  function findPhone(web) {
    const text = parseQuoted(lsGet(web, 'last-wid-md')) || lsGet(web, 'last-wid-md') ||
      parseQuoted(lsGet(web, 'WALid')) || '';
    // JID format: <phone>:<device>@c.us or <phone>@s.whatsapp.net
    const m = text.match(/(\d{7,15})(?::\d+)?@(?:c\.us|s\.whatsapp\.net)/);
    return m ? `+${m[1]}` : null;
  }

  function findDisplayName(web, dbs) {
    // WhatsApp Web stores the profile pushname under a hashed localStorage key
    // as a JSON-quoted human name; pick a plain title-case quoted string that
    // is not a status/flag value.
    for (const [k, raw] of web.localStorage || []) {
      if (/^(Session|WALangPhonePref|RSTData|WAUnknownID|WALid|last-wid-md)$/.test(k)) continue;
      const value = parseQuoted(raw);
      if (!value || value.length < 3 || value.length > 60) continue;
      if (!/^[\p{L}][\p{L}\p{M} .'\-]+$/u.test(value)) continue;
      if (!/\s/.test(value) || /^(ACCEPTED|NOT_ACCEPTED|TRUE|FALSE)$/i.test(value)) continue;
      return value;
    }
    for (const dbsnap of dbs || []) {
      if (dbsnap.name !== 'wawc') continue;
      for (const store of dbsnap.stores || []) {
        if (store.name !== 'user') continue;
        for (const e of store.entries || []) {
          const k = String(e.key);
          if (/^(pushname|displayName|display_name|name|me\.pushname)$/i.test(k) && typeof e.value === 'string' && e.value.trim()) {
            return e.value.trim();
          }
        }
      }
    }
    // When the "You" drawer is open, the name appears in a titled span.
    const title = document.querySelector('[title]:not([aria-label])')?.getAttribute('title');
    return title && /^[\p{L}][\p{L}\p{M} .'\-]{2,60}$/u.test(title) && /\s/.test(title) ? title : null;
  }

  function findAvatarUrl(web, dbs) {
    const fromLs = parseQuoted(lsGet(web, 'WACachedProfilePicEURL'));
    if (fromLs && /^https?:/.test(fromLs)) return fromLs;
    for (const dbsnap of dbs || []) {
      if (dbsnap.name !== 'wawc') continue;
      for (const store of dbsnap.stores || []) {
        if (store.name !== 'user') continue;
        for (const e of store.entries || []) {
          if (/avatar|profile.?pic/i.test(String(e.key))) {
            const url = parseQuoted(e.value) || e.value;
            if (typeof url === 'string' && /^https?:/.test(url)) return url;
          }
        }
      }
    }
    return null;
  }

  // ------------------------------------------------------------------
  // Profile state (metadata in vault, decrypted snapshots cached per load)
  // ------------------------------------------------------------------
  let profiles = [];
  let activeId = null;
  let busy = false;
  let ui = null;
  let currentLabel = null;
  const snapshotCache = new Map(); // profile.id -> plain snapshot (web decrypted)
  const signatureCache = new Map(); // profile.id -> signature

  function uid() {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  }

  async function loadState() {
    profiles = await vaultGetAll('profiles');
    profiles.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    activeId = (await vaultGet('meta', 'activeId'))?.value ?? null;
    for (const p of profiles) {
      if (p.signature) signatureCache.set(p.id, p.signature);
    }
  }

  function setActiveId(id) {
    activeId = id;
    return vaultPut('meta', { key: 'activeId', value: id });
  }

  async function getPlainSnapshot(id) {
    if (snapshotCache.has(id)) return snapshotCache.get(id);
    const snap = await vaultGet('snapshots', id);
    if (!snap) return null;
    const copy = { ...snap, web: await decryptSerializable(snap.encWeb) };
    snapshotCache.set(id, copy);
    return copy;
  }

  async function saveSnapshot(profile, snapshot) {
    // Only encWeb (AES-GCM) and structured-clone IDB values are persisted;
    // the plain web-storage copy stays in memory for this page load only.
    const { web, ...persisted } = snapshot;
    await vaultPut('snapshots', { ...persisted, profileId: profile.id });
    snapshotCache.set(profile.id, { ...persisted, web });
    signatureCache.set(profile.id, snapshot.signature);
    profile.savedAt = snapshot.savedAt;
    profile.signature = snapshot.signature;
    profile.sizeBytes = snapshot.sizeBytes;
    profile.phone = findPhone(web || {}) || profile.phone || null;
    await vaultPut('profiles', profile);
  }

  function hasAuthSnapshot(snap) {
    return (snap?.dbs || []).some(d => d.name === 'wawc') &&
      (snap.dbs.find(d => d.name === 'wawc')?.stores.find(s => s.name === 'user')?.entries.length || 0) > 0;
  }

  async function captureSnapshot() {
    const web = {
      localStorage: storageEntries(localStorage),
      sessionStorage: storageEntries(sessionStorage, isReservedSessionKey),
      cookies: readCookies(),
    };
    const dbs = await readSiteDbs();
    const signature = await computeSignature(web, dbs);
    const encWeb = await encryptSerializable(web);
    return {
      version: 1,
      savedAt: Date.now(),
      signature,
      encWeb,
      dbs,
      sizeBytes: estimateSize(encWeb) + estimateSize(dbs),
      web,
    };
  }

  function findProfile(snapshot) {
    const bySig = profiles.find(p => signatureCache.get(p.id) === snapshot.signature);
    if (bySig) return bySig;
    const phone = findPhone(snapshot.web);
    if (phone) {
      const byPhone = profiles.find(p => p.phone === phone);
      if (byPhone) return byPhone;
    }
    return null;
  }

  let lastCaptureAt = 0;

  async function captureActive(force = false) {
    if (isLocked()) return null;
    if (!force && Date.now() - lastCaptureAt < CONFIG.minCaptureIntervalMs) return null;
    if (!await isLoggedIn()) return null;
    const snapshot = await captureSnapshot();
    if (!hasAuthSnapshot(snapshot)) return null;
    lastCaptureAt = Date.now();
    let profile = findProfile(snapshot);
    const name = findDisplayName(snapshot.web, snapshot.dbs);
    const avatarUrl = findAvatarUrl(snapshot.web, snapshot.dbs);
    const isNew = !profile;
    if (!profile) {
      profile = {
        id: uid(),
        label: name || `Account ${profiles.length + 1}`,
        createdAt: Date.now(),
      };
      profiles.push(profile);
    } else if (name && /^Account \d+$/.test(profile.label)) {
      profile.label = name;
    }
    if (avatarUrl) profile.avatarUrl = avatarUrl;
    await saveSnapshot(profile, snapshot);
    await setActiveId(profile.id);
    if (isNew) toast(`Auto-saved ${profile.label}`, 'ok');
    render();
    return profile;
  }

  async function switchToProfile(id) {
    if (busy) return;
    if (isLocked()) {
      toast('Vault is locked. Unlock it first.', 'err');
      return;
    }
    const target = profiles.find(p => p.id === id);
    if (!target) {
      toast('Saved account not found.', 'err');
      return;
    }
    const targetSnap = await getPlainSnapshot(id);
    if (!targetSnap || !hasAuthSnapshot(targetSnap)) {
      toast('This saved account has no WhatsApp session.', 'err');
      return;
    }

    busy = true;
    setBusy(true, `Switching to ${target.label}…`, 'Saving current session and restoring account');
    await nextPaint();
    let outgoing = null;
    try {
      // Preserve and persist the outgoing session before wiping origin storage.
      if (await isLoggedIn()) {
        outgoing = await captureSnapshot();
        const current = findProfile(outgoing);
        if (current) await saveSnapshot(current, outgoing);
      }
      sessionStorage.setItem(CONFIG.switchFlagKey, '1');
      try {
        await clearSiteStorage();
        await restoreSiteDbs(targetSnap.dbs);
        applyWebStorage(targetSnap.web);
      } catch (e) {
        // Best-effort recovery of the outgoing session on a failed restore.
        if (outgoing) {
          try { await restoreSnapshotData(outgoing); } catch (_) { /* ignore */ }
        }
        throw e;
      }
      sessionStorage.setItem(CONFIG.switchFlagKey, '1');
      sessionStorage.setItem(CONFIG.toastKey, `Switched to ${target.label}`);
      await setActiveId(target.id);
      channel?.postMessage({ type: 'switched', profileId: target.id });
      // Reload immediately: WhatsApp's workers must not write into the new jar.
      location.reload();
    } catch (e) {
      console.error('[WAS] Switch failed', e);
      sessionStorage.removeItem(CONFIG.switchFlagKey);
      sessionStorage.removeItem(CONFIG.toastKey);
      toast(`Switch failed: ${e.message}`, 'err');
      showErrorBanner(e);
      setBusy(false);
    } finally {
      busy = false;
    }
  }

  async function goAnonymous() {
    if (busy) return;
    if (isLocked()) {
      toast('Vault is locked. Unlock it first.', 'err');
      return;
    }
    busy = true;
    setBusy(true, 'Signing out…', 'Clearing WhatsApp Web session');
    await nextPaint();
    try {
      await clearSiteStorage();
      sessionStorage.setItem(CONFIG.switchFlagKey, '1');
      sessionStorage.setItem(CONFIG.toastKey, 'Signed out of WhatsApp');
      await setActiveId(null);
      channel?.postMessage({ type: 'switched', profileId: null });
      location.reload();
    } catch (e) {
      console.error('[WAS] Sign out failed', e);
      sessionStorage.removeItem(CONFIG.switchFlagKey);
      toast(`Could not sign out: ${e.message}`, 'err');
      showErrorBanner(e);
      setBusy(false);
    } finally {
      busy = false;
    }
  }

  // ------------------------------------------------------------------
  // Load-time guard: block WhatsApp's beforeunload/pagehide storage flush
  // while a switch is in flight. Must be registered at document-start.
  // ------------------------------------------------------------------
  function installSwitchGuard() {
    if (sessionStorage.getItem(CONFIG.switchFlagKey) === '1' && document.readyState === 'loading') {
      // Fresh document after reload: no page listeners exist yet; clear the flag.
      sessionStorage.removeItem(CONFIG.switchFlagKey);
      return;
    }
    const block = (e) => {
      if (sessionStorage.getItem(CONFIG.switchFlagKey) === '1') {
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener('beforeunload', block, true);
    window.addEventListener('pagehide', block, true);
    window.addEventListener('unload', block, true);
  }

  // BroadcastChannel propagates switches to other open web.whatsapp.com tabs.
  const channel = typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel(CONFIG.channelName)
    : null;
  if (channel) {
    channel.addEventListener('message', (e) => {
      if (e.data?.type !== 'switched') return;
      // Block this tab's unload flush before reloading into the other account.
      sessionStorage.setItem(CONFIG.switchFlagKey, '1');
      location.reload();
    });
  }

  // ------------------------------------------------------------------
  // UI
  // ------------------------------------------------------------------
  function addStyle() {
    if (document.getElementById('was-style')) return;
    const style = document.createElement('style');
    style.id = 'was-style';
    style.textContent = `
      :root {
        --was-bg: #111b21;
        --was-card: #202c33;
        --was-border: #2a3942;
        --was-text: #e9edef;
        --was-muted: #8696a0;
        --was-note: #667781;
        --was-launch-bg: #202c33;
        --was-toast-bg: #202c33;
        --was-backdrop: rgba(0,0,0,.5);
        --was-anon-avatar: #3b4a54;
        --was-focus: rgba(37,211,102,.6);
        --was-active-bg: rgba(0,168,132,.16);
      }
      @media (prefers-color-scheme: light) {
        :root {
          --was-bg: #ffffff;
          --was-card: #f0f2f5;
          --was-border: #d1d7db;
          --was-text: #111b21;
          --was-muted: #54656f;
          --was-note: #667781;
          --was-launch-bg: #ffffff;
          --was-toast-bg: #ffffff;
          --was-backdrop: rgba(0,0,0,.3);
          --was-anon-avatar: #c4ccd1;
          --was-focus: rgba(0,168,132,.5);
          --was-active-bg: rgba(0,168,132,.12);
        }
      }
      #was-launch {
        position: fixed; right: 16px; bottom: 16px; z-index: 2147483645;
        width: 46px; height: 46px; border-radius: 50%; overflow: hidden;
        border: 1px solid #00a884; background: var(--was-launch-bg); color: #00a884;
        font: 700 15px system-ui, sans-serif; cursor: pointer;
        box-shadow: 0 4px 18px rgba(0,0,0,.3);
        display: flex; align-items: center; justify-content: center; padding: 0;
      }
      #was-launch img { width: 100%; height: 100%; object-fit: cover; }
      #was-launch:hover { background: #00a884; color: #fff; }
      #was-backdrop {
        position: fixed; inset: 0; z-index: 2147483646;
        background: var(--was-backdrop);
      }
      #was-backdrop[hidden] { display: none; }
      #was-panel {
        position: fixed; right: 16px; bottom: 76px; z-index: 2147483647;
        width: 340px; max-width: calc(100vw - 32px);
        height: 460px; max-height: calc(100vh - 102px);
        display: flex; flex-direction: column;
        background: var(--was-bg); color: var(--was-text);
        border: 1px solid var(--was-border); border-radius: 14px;
        box-shadow: 0 12px 40px rgba(0,0,0,.35);
        font: 13px system-ui, sans-serif; padding: 18px;
      }
      #was-panel[hidden] { display: none; }
      #was-panel:focus { outline: none; }
      .was-head, .was-status, .was-section, .was-note { flex: 0 0 auto; }
      #was-list-wrap { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 4px 4px 4px 0; }
      .was-account:focus-visible {
        outline: none; box-shadow: inset 0 0 0 2px var(--was-focus);
      }
      #was-close:focus-visible, .was-icon-btn:focus-visible {
        outline: 2px solid #00a884; outline-offset: 2px;
      }
      #was-panel .was-avatar, #was-launch {
        border-radius: 50% !important; overflow: hidden !important; padding: 0 !important;
      }
      #was-panel .was-avatar img, #was-launch img {
        display: block !important; width: 100% !important; height: 100% !important;
        max-width: none !important; max-height: none !important;
        object-fit: cover !important; border-radius: 0 !important; margin: 0 !important;
      }
      .was-head { display: flex; align-items: center; justify-content: space-between; }
      .was-title { font-size: 16px; font-weight: 700; color: #00a884; }
      .was-close { background: none; border: 0; color: var(--was-muted); font-size: 20px; cursor: pointer; line-height: 1; }
      .was-close:hover { color: var(--was-text); }
      .was-status { color: var(--was-muted); font-size: 12px; margin: 8px 0 20px; }
      .was-section { color: var(--was-note); font-size: 11px; font-weight: 600; margin: 0 0 12px; text-transform: uppercase; letter-spacing: .06em; }
      .was-account {
        display: flex; align-items: center; gap: 12px;
        padding: 12px; margin-bottom: 10px; border: 1px solid var(--was-border);
        border-radius: 10px; background: var(--was-card);
      }
      .was-account.is-active { border-color: #00a884; }
      .was-avatar {
        width: 38px; height: 38px; border-radius: 50%; flex: 0 0 38px;
        display: flex; align-items: center; justify-content: center; overflow: hidden;
        background: #00a884; color: #fff; font-weight: 700; font-size: 15px;
      }
      .was-avatar img { width: 100%; height: 100%; object-fit: cover; }
      .was-account.was-anon .was-avatar { background: var(--was-anon-avatar); }
      .was-info { flex: 1; min-width: 0; cursor: pointer; }
      .was-label { font-size: 14px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .was-meta { color: var(--was-muted); font-size: 11px; margin-top: 6px; display: flex; align-items: center; gap: 8px; }
      .was-dot { width: 7px; height: 7px; border-radius: 50%; flex: 0 0 7px; background: #25d366; }
      .was-account.is-stale .was-dot { background: #ef4444; }
      .was-active-tag {
        color: #00a884; font-weight: 700; font-size: 10px;
        background: var(--was-active-bg); border-radius: 4px; padding: 2px 6px;
      }
      .was-account-btns { display: flex; gap: 6px; }
      .was-icon-btn { background: none; border: 0; color: var(--was-muted); cursor: pointer; font-size: 15px; line-height: 1; padding: 5px; }
      .was-icon-btn:hover { color: #00a884; }
      .was-icon-btn:disabled { opacity: .5; cursor: not-allowed; }
      .was-note { color: var(--was-note); font-size: 10px; margin-top: 14px; line-height: 1.5; }
      .was-vault { flex: 0 0 auto; border-top: 1px solid var(--was-border); margin-top: 12px; padding-top: 10px; display: flex; flex-direction: column; gap: 8px; }
      .was-vault[hidden] { display: none; }
      .was-vault-label { color: var(--was-muted); font-size: 11px; }
      .was-vault-actions { display: flex; flex-wrap: wrap; gap: 6px; }
      .was-vault-btn {
        background: var(--was-card); color: var(--was-text); border: 1px solid var(--was-border);
        border-radius: 6px; padding: 5px 8px; font: 600 11px system-ui, sans-serif; cursor: pointer;
      }
      .was-vault-btn:hover { border-color: #00a884; }
      .was-vault-btn.danger:hover { border-color: #ef4444; color: #ef4444; }
      .was-vault-btn:focus-visible { outline: 2px solid #00a884; outline-offset: 2px; }
      .was-auth {
        flex: 1 1 auto; min-height: 0; overflow-y: auto; display: flex; flex-direction: column;
        gap: 10px; padding: 4px 0;
      }
      .was-auth[hidden] { display: none; }
      .was-auth-title { font-size: 14px; font-weight: 700; }
      .was-auth-hint { color: var(--was-muted); font-size: 11px; line-height: 1.45; }
      .was-input {
        width: 100%; box-sizing: border-box; background: var(--was-card); color: var(--was-text);
        border: 1px solid var(--was-border); border-radius: 8px; padding: 9px 10px;
        font: 13px system-ui, sans-serif;
      }
      .was-input:focus { outline: 2px solid #00a884; outline-offset: 1px; }
      .was-input[hidden] { display: none; }
      .was-auth-error { color: #ff8a80; font-size: 11px; min-height: 14px; }
      .was-auth-buttons { display: flex; gap: 8px; flex-wrap: wrap; }
      .was-primary { background: #00a884; color: #fff; border-color: #00a884; }
      .was-primary:hover { background: #008f70; color: #fff; }
      .was-toast {
        position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%);
        z-index: 2147483647; background: var(--was-toast-bg); color: var(--was-text);
        border: 1px solid #00a884; border-radius: 8px; padding: 8px 14px;
        font: 12px system-ui, sans-serif; pointer-events: none;
        box-shadow: 0 6px 24px rgba(0,0,0,.3); max-width: calc(100vw - 32px);
      }
      .was-toast.is-error { border-color: #ef4444; }
      #was-banner {
        position: fixed; top: 0; left: 0; right: 0; z-index: 2147483647;
        background: #2a1410; color: #ffe8e0; border-bottom: 2px solid #ef4444;
        padding: 10px 16px; box-shadow: 0 4px 18px rgba(0,0,0,.6);
        font: 13px system-ui, sans-serif; display: flex; align-items: center; gap: 12px;
      }
      #was-banner .was-banner-title { font-weight: 700; color: #ff8a80; }
      #was-banner .was-banner-msg { color: #f0d8d0; font-size: 12px; margin-top: 2px; line-height: 1.4; }
      #was-banner .was-banner-actions { margin-left: auto; display: flex; gap: 6px; flex: 0 0 auto; }
      #was-banner button {
        background: #3a2018; color: #ffd5c2; border: 1px solid #ef4444;
        border-radius: 6px; padding: 5px 10px; cursor: pointer;
        font: 600 11px system-ui, sans-serif;
      }
      #was-banner button:hover { background: #ef4444; color: #fff; }
      #was-busy {
        position: fixed; inset: 0; z-index: 2147483647;
        background: rgba(0,0,0,.65); backdrop-filter: blur(2px);
        display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16px;
        cursor: wait; user-select: none;
        font: 14px system-ui, sans-serif; color: #e9edef;
      }
      #was-busy[hidden] { display: none; }
      .was-spinner {
        width: 44px; height: 44px; border-radius: 50%;
        border: 3px solid rgba(0,168,132,.25); border-top-color: #00a884;
        animation: was-spin .8s linear infinite;
      }
      .was-busy-msg { font-weight: 600; letter-spacing: .01em; }
      .was-busy-sub { color: #8696a0; font-size: 12px; margin-top: -8px; }
      @keyframes was-spin { to { transform: rotate(360deg); } }
      @media (prefers-reduced-motion: reduce) {
        .was-spinner { animation: was-pulse 1.2s ease-in-out infinite; }
        @keyframes was-pulse { 50% { opacity: .35; } }
      }
    `;
    document.head.appendChild(style);
  }

  function toast(message, kind) {
    const node = el('div', `was-toast${kind === 'err' ? ' is-error' : ''}`, message);
    document.body.appendChild(node);
    setTimeout(() => node.remove(), CONFIG.toastMs);
  }

  let banner = null;

  function showBanner(title, message) {
    if (!banner) {
      banner = el('div');
      banner.id = 'was-banner';
      const text = el('div');
      text.append(el('div', 'was-banner-title', title), el('div', 'was-banner-msg', message));
      const actions = el('div', 'was-banner-actions');
      const retry = el('button', null, 'Retry');
      retry.addEventListener('click', () => { initStarted = false; startInit(); });
      const close = el('button', null, '×');
      close.title = 'Dismiss';
      close.addEventListener('click', hideBanner);
      actions.append(retry, close);
      banner.append(text, actions);
      document.body.prepend(banner);
    } else {
      banner.querySelector('.was-banner-title').textContent = title;
      banner.querySelector('.was-banner-msg').textContent = message;
    }
  }

  function hideBanner() {
    banner?.remove();
    banner = null;
  }

  function showErrorBanner(err) {
    const msg = String(err?.message || err || 'Unknown error.');
    if (/QuotaExceeded|quota/i.test(msg)) {
      showBanner('WhatsApp Account Switcher — browser storage full',
        'Bigger chat caches could not be saved. Delete an old account in the panel or free browser storage, then click Retry.');
    } else if (/IndexedDB|blocked|Timed out|Vault/i.test(msg)) {
      showBanner('WhatsApp Account Switcher — storage access problem',
        `${msg} Close other web.whatsapp.com tabs, make sure site data is allowed, and click Retry.`);
    } else {
      showBanner('WhatsApp Account Switcher — error', msg);
    }
  }

  function setBusy(on, message, subtext) {
    if (!ui) return;
    for (const btn of ui.panel.querySelectorAll('button')) btn.disabled = on;
    ui.launch.disabled = on;
    ui.busyOverlay.hidden = !on;
    if (on) {
      ui.busyMsg.textContent = message || 'Switching…';
      ui.busySub.textContent = subtext || 'Saving session and reloading page';
    }
  }

  function nextPaint() {
    // Let the spinner paint before the heavy synchronous storage work starts.
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }

  function avatarNode(profile) {
    const box = el('div', 'was-avatar', profile.avatarUrl ? null : (profile.label || '?')[0].toUpperCase());
    if (profile.avatarUrl) {
      const img = el('img');
      img.src = profile.avatarUrl;
      img.alt = profile.label || '';
      box.appendChild(img);
    }
    return box;
  }

  function formatSize(bytes) {
    if (!bytes) return '';
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function formatSaved(ts) {
    if (!ts) return 'Saved';
    const days = Math.floor((Date.now() - ts) / 86400000);
    if (days <= 0) return 'Saved today';
    if (days === 1) return 'Saved yesterday';
    if (days <= CONFIG.staleWarningDays) return `Saved ${days}d ago`;
    return `Saved ${new Date(ts).toLocaleDateString()}`;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function buildUI() {
    if (ui) return;
    const backdrop = el('div');
    backdrop.id = 'was-backdrop';
    backdrop.hidden = true;

    const launch = el('button');
    launch.id = 'was-launch';
    launch.title = 'WhatsApp Account Switcher (Alt+W)';
    launch.textContent = 'WA';

    const panel = el('div');
    panel.id = 'was-panel';
    panel.tabIndex = -1;
    panel.hidden = true;

    const head = el('div', 'was-head');
    head.appendChild(el('span', 'was-title', 'Account Switcher'));
    const close = el('button', 'was-close', '×');
    close.title = 'Close';
    head.appendChild(close);
    panel.appendChild(head);

    const status = el('div', 'was-status');
    panel.appendChild(status);
    const section = el('div', 'was-section', 'Saved accounts');
    panel.appendChild(section);

    const listWrap = el('div');
    listWrap.id = 'was-list-wrap';
    const list = el('div');
    listWrap.appendChild(list);
    panel.appendChild(listWrap);

    const authForm = el('form', 'was-auth');
    authForm.hidden = true;
    const authTitle = el('div', 'was-auth-title');
    const authHint = el('div', 'was-auth-hint');
    const authOld = el('input', 'was-input');
    authOld.type = 'password';
    authOld.placeholder = 'Passphrase';
    authOld.autocomplete = 'current-password';
    const authNew = el('input', 'was-input');
    authNew.type = 'password';
    authNew.placeholder = 'New passphrase';
    authNew.autocomplete = 'new-password';
    const authConfirm = el('input', 'was-input');
    authConfirm.type = 'password';
    authConfirm.placeholder = 'Confirm new passphrase';
    authConfirm.autocomplete = 'new-password';
    const authError = el('div', 'was-auth-error');
    authError.setAttribute('role', 'alert');
    const authButtons = el('div', 'was-auth-buttons');
    const authSubmit = el('button', 'was-vault-btn was-primary', 'Unlock');
    authSubmit.type = 'submit';
    const authCancel = el('button', 'was-vault-btn', 'Cancel');
    authCancel.type = 'button';
    const authReset = el('button', 'was-vault-btn danger', 'Forgot passphrase? Reset vault');
    authReset.type = 'button';
    authButtons.append(authSubmit, authCancel, authReset);
    authForm.append(authTitle, authHint, authOld, authNew, authConfirm, authError, authButtons);
    panel.appendChild(authForm);

    const vaultBox = el('div', 'was-vault');
    const vaultLabel = el('div', 'was-vault-label');
    const vaultActions = el('div', 'was-vault-actions');
    vaultBox.append(vaultLabel, vaultActions);
    panel.appendChild(vaultBox);

    const note = el('div', 'was-note');
    panel.appendChild(note);

    const busyOverlay = el('div');
    busyOverlay.id = 'was-busy';
    busyOverlay.hidden = true;
    const spinner = el('div', 'was-spinner');
    const busyMsg = el('div', 'was-busy-msg', 'Switching…');
    const busySub = el('div', 'was-busy-sub', 'Saving session and reloading page');
    busyOverlay.append(spinner, busyMsg, busySub);
    busyOverlay.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    document.body.append(backdrop, launch, panel, busyOverlay);

    launch.addEventListener('click', openPanel);
    close.addEventListener('click', closePanel);
    backdrop.addEventListener('click', closePanel);
    authForm.addEventListener('submit', onAuthSubmit);
    authCancel.addEventListener('click', () => {
      if (isLocked()) closePanel();
      else {
        authMode = null;
        authError.textContent = '';
        render();
        ui.panel.focus();
      }
    });
    authReset.addEventListener('click', () => {
      if (!confirm('Reset vault? All saved accounts, sessions and chat caches will be permanently deleted. Your passphrase cannot be recovered.')) return;
      if (!confirm('Are you sure? Saved sessions will be removed from this browser.')) return;
      runAuthAction(async () => {
        await resetVault();
        authMode = null;
        toast('Vault reset. Saved accounts were cleared.', 'ok');
        await onVaultUnlocked();
      });
    });

    ui = {
      launch, backdrop, panel, status, section, listWrap, list,
      authForm, authTitle, authHint, authOld, authNew, authConfirm, authError,
      authSubmit, authCancel, authReset,
      vaultBox, vaultLabel, vaultActions, note, busyOverlay, busyMsg, busySub,
    };
    render();
  }

  function validateNewPassphrase(passphrase, confirmation) {
    if (passphrase.length < CONFIG.minPassphraseLength) {
      throw new Error(`Passphrase must be at least ${CONFIG.minPassphraseLength} characters.`);
    }
    if (passphrase !== confirmation) throw new Error('Passphrases do not match.');
  }

  async function runAuthAction(fn) {
    if (authBusy) return;
    authBusy = true;
    if (ui) {
      ui.authError.textContent = '';
      for (const control of ui.authForm.querySelectorAll('input, button')) control.disabled = true;
    }
    try {
      await fn();
    } catch (e) {
      if (ui) ui.authError.textContent = String(e?.message || e || 'Operation failed.');
    } finally {
      authBusy = false;
      if (ui) {
        for (const control of ui.authForm.querySelectorAll('input, button')) control.disabled = false;
      }
      render();
    }
  }

  function onAuthSubmit(e) {
    e.preventDefault();
    if (!ui || authBusy) return;
    const mode = isLocked() ? 'unlock' : authMode;
    const oldPass = ui.authOld.value;
    const newPass = ui.authNew.value;
    const confirmation = ui.authConfirm.value;
    runAuthAction(async () => {
      if (mode === 'unlock') {
        if (!oldPass) throw new Error('Enter your passphrase.');
        await unlockVault(oldPass);
        ui.authOld.value = '';
        authMode = null;
        toast('Vault unlocked.', 'ok');
        await onVaultUnlocked();
      } else if (mode === 'enable') {
        validateNewPassphrase(newPass, confirmation);
        await enablePassphrase(newPass);
        ui.authOld.value = '';
        ui.authNew.value = '';
        ui.authConfirm.value = '';
        authMode = null;
        toast('Passphrase protection enabled.', 'ok');
      } else if (mode === 'change') {
        if (!oldPass) throw new Error('Enter your current passphrase.');
        validateNewPassphrase(newPass, confirmation);
        await changePassphrase(oldPass, newPass);
        ui.authOld.value = '';
        ui.authNew.value = '';
        ui.authConfirm.value = '';
        authMode = null;
        toast('Passphrase changed.', 'ok');
      }
    });
  }

  function openAuth(mode) {
    if (!ui) return;
    if (isLocked()) mode = 'unlock';
    authMode = mode;
    ui.authOld.value = '';
    ui.authNew.value = '';
    ui.authConfirm.value = '';
    ui.authError.textContent = '';
    render();
    focusAuthInput();
  }

  function focusAuthInput() {
    if (!ui || ui.authForm.hidden) return;
    const mode = isLocked() ? 'unlock' : authMode;
    const target = mode === 'enable' ? ui.authNew : ui.authOld;
    target?.focus();
  }

  function configureAuthForm(mode) {
    ui.authTitle.textContent = mode === 'unlock' ? 'Unlock vault'
      : mode === 'enable' ? 'Enable passphrase' : 'Change passphrase';
    ui.authHint.textContent = mode === 'unlock'
      ? 'Enter your passphrase. It is never stored; the vault stays unlocked for this tab until you lock it or close the tab.'
      : mode === 'enable'
        ? `At least ${CONFIG.minPassphraseLength} characters. The passphrase is never stored; losing it requires resetting the vault.`
        : `Enter the current passphrase and a new one (at least ${CONFIG.minPassphraseLength} characters).`;
    ui.authOld.hidden = mode === 'enable';
    ui.authNew.hidden = mode === 'unlock';
    ui.authConfirm.hidden = mode === 'unlock';
    ui.authOld.placeholder = mode === 'change' ? 'Current passphrase' : 'Passphrase';
    ui.authSubmit.textContent = mode === 'unlock' ? 'Unlock' : mode === 'enable' ? 'Enable' : 'Change passphrase';
    ui.authCancel.textContent = mode === 'unlock' && isLocked() ? 'Close' : 'Cancel';
    ui.authReset.hidden = mode !== 'unlock';
  }

  function renderVaultControls() {
    ui.vaultLabel.textContent = isPassphraseMode()
      ? 'Passphrase protection: on · unlocked'
      : 'Encryption key: stored on this device';
    ui.vaultActions.replaceChildren();
    const addButton = (label, className, onClick) => {
      const button = el('button', `was-vault-btn${className ? ` ${className}` : ''}`, label);
      button.type = 'button';
      button.addEventListener('click', onClick);
      ui.vaultActions.appendChild(button);
      return button;
    };
    if (isPassphraseMode()) {
      addButton('Change passphrase', '', () => openAuth('change'));
      addButton('Lock', '', () => {
        lockVault();
        authMode = null;
        toast('Vault locked.', 'ok');
        render();
      });
      addButton('Disable passphrase', 'danger', () => {
        if (!confirm('Disable passphrase protection? The vault key will be stored on this device again.')) return;
        runAuthAction(async () => {
          await disablePassphrase();
          toast('Passphrase protection disabled.', 'ok');
        });
      });
    } else {
      addButton('Enable passphrase', '', () => openAuth('enable'));
    }
  }

  function render() {
    if (!ui) return;
    const active = profiles.find(p => p.id === activeId);
    const locked = isLocked();
    ui.launch.replaceChildren();
    if (active?.avatarUrl) {
      const img = el('img');
      img.src = active.avatarUrl;
      img.alt = active.label || '';
      ui.launch.appendChild(img);
    } else {
      ui.launch.textContent = active ? (active.label?.[0]?.toUpperCase() || 'WA') : 'WA';
    }
    ui.launch.title = locked
      ? 'WhatsApp Account Switcher (Alt+W) — vault locked'
      : 'WhatsApp Account Switcher (Alt+W)';
    const statusName = currentLabel ? `Active: ${currentLabel}` : active ? `Active: ${active.label}` : 'Anonymous';
    ui.status.textContent = `${statusName} · ${profiles.length} saved${locked ? ' · vault locked' : ''}`;

    const mode = locked ? 'unlock' : authMode;
    const showForm = !!mode;
    ui.section.hidden = locked || showForm;
    ui.listWrap.hidden = locked || showForm;
    ui.vaultBox.hidden = locked || showForm;
    ui.authForm.hidden = !showForm;
    ui.note.textContent = isPassphraseMode()
      ? (locked
        ? 'Saved snapshots are encrypted and locked. Metadata, IndexedDB structured clones and the live WhatsApp session are not protected by this vault.'
        : 'Serializable snapshots are encrypted with a passphrase-derived key. Metadata, IndexedDB structured clones and live WhatsApp storage are not protected.')
      : 'Serializable snapshots are encrypted with a key stored in this origin. Binary values, CryptoKey records and the live WhatsApp session are not encrypted.';

    if (showForm) {
      configureAuthForm(mode);
      ui.list.replaceChildren();
      return;
    }
    renderVaultControls();

    ui.list.replaceChildren();
    for (const profile of profiles) {
      const stale = profile.savedAt && (Date.now() - profile.savedAt) / 86400000 > CONFIG.staleWarningDays;
      const row = el('div', `was-account${profile.id === activeId ? ' is-active' : ''}${stale ? ' is-stale' : ''}`);
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      const info = el('div', 'was-info');
      const meta = el('div', 'was-meta');
      if (profile.id === activeId) meta.appendChild(el('span', 'was-active-tag', 'ACTIVE'));
      meta.appendChild(el('span', 'was-dot'));
      const size = formatSize(profile.sizeBytes);
      meta.appendChild(document.createTextNode(
        `${formatSaved(profile.savedAt)}${size ? ` · ${size}` : ''}${stale ? ' · may be revoked' : ''}`
      ));
      info.append(
        el('div', 'was-label', profile.phone && profile.label === profile.phone ? profile.phone : profile.label),
        meta
      );
      info.title = `${profile.phone ? `${profile.phone}\n` : ''}Click to switch`;
      info.addEventListener('click', () => switchToProfile(profile.id));

      const btns = el('div', 'was-account-btns');
      const rename = el('button', 'was-icon-btn', '✎');
      rename.title = 'Rename';
      rename.addEventListener('click', async (e) => {
        e.stopPropagation();
        const next = prompt('Account label:', profile.label);
        if (next == null || !next.trim()) return;
        profile.label = next.trim();
        await vaultPut('profiles', profile);
        render();
      });
      const remove = el('button', 'was-icon-btn', '🗑');
      remove.title = 'Delete';
      remove.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!confirm(`Delete "${profile.label}" and its local session?`)) return;
        profiles = profiles.filter(p => p.id !== profile.id);
        snapshotCache.delete(profile.id);
        signatureCache.delete(profile.id);
        await vaultDelete('snapshots', profile.id);
        await vaultDelete('profiles', profile.id);
        if (activeId === profile.id) await setActiveId(null);
        render();
      });
      btns.append(rename, remove);
      row.append(avatarNode(profile), info, btns);
      ui.list.appendChild(row);
    }

    const anon = el('div', `was-account was-anon${!activeId ? ' is-active' : ''}`);
    anon.tabIndex = 0;
    anon.setAttribute('role', 'button');
    const anonInfo = el('div', 'was-info');
    anonInfo.append(
      el('div', 'was-label', 'Anonymous'),
      el('div', 'was-meta', !activeId ? 'ACTIVE · Sign out of WhatsApp' : 'Sign out of WhatsApp')
    );
    anonInfo.title = 'Log out of WhatsApp Web';
    anonInfo.addEventListener('click', goAnonymous);
    anon.append(el('div', 'was-avatar', '?'), anonInfo);
    ui.list.appendChild(anon);
  }

  let previousFocus = null;
  let inertNodes = [];

  function openPanel() {
    if (!ui || !ui.panel.hidden) return;
    previousFocus = document.activeElement;
    inertNodes = [...document.body.children].filter(n =>
      n !== ui.backdrop && n !== ui.panel && n !== ui.busyOverlay &&
      n.id !== 'was-banner' && !n.classList?.contains('was-toast')
    );
    for (const n of inertNodes) n.inert = true;
    ui.backdrop.hidden = false;
    ui.panel.hidden = false;
    document.body.style.overflow = 'hidden';
    render();
    if (isLocked()) focusAuthInput();
    else ui.panel.focus();
  }

  function closePanel() {
    if (busy || !ui || ui.panel.hidden) return;
    if (!isLocked() && authMode) {
      authMode = null;
      ui.authError.textContent = '';
      ui.authOld.value = '';
      ui.authNew.value = '';
      ui.authConfirm.value = '';
    }
    ui.panel.hidden = true;
    ui.backdrop.hidden = true;
    for (const n of inertNodes) n.inert = false;
    inertNodes = [];
    document.body.style.overflow = '';
    if (previousFocus?.isConnected) previousFocus.focus();
    previousFocus = null;
  }

  let shortcutsBound = false;

  function bindShortcuts() {
    if (shortcutsBound) return;
    shortcutsBound = true;
    window.addEventListener('keydown', (e) => {
      if (!ui) return;
      if (busy) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (ui.panel.hidden) {
        if (!e.altKey || e.ctrlKey || e.metaKey || e.key.toLowerCase() !== 'w') return;
        const t = e.target;
        if (t?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName || '')) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        openPanel();
        return;
      }

      e.stopImmediatePropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        if (authMode && !isLocked()) {
          authMode = null;
          ui.authError.textContent = '';
          ui.authOld.value = '';
          ui.authNew.value = '';
          ui.authConfirm.value = '';
          render();
          ui.panel.focus();
        } else {
          closePanel();
        }
        return;
      }

      const focusables = [...ui.panel.querySelectorAll('button, input, [tabindex="0"]')]
        .filter(n => !n.disabled && n.offsetParent !== null);
      const rows = [...ui.list.querySelectorAll('.was-account')];

      if (e.key === 'Tab' && focusables.length) {
        e.preventDefault();
        const idx = focusables.indexOf(document.activeElement);
        const next = e.shiftKey
          ? (idx <= 0 ? focusables.length - 1 : idx - 1)
          : (idx === -1 || idx === focusables.length - 1 ? 0 : idx + 1);
        focusables[next].focus();
        return;
      }

      if (['ArrowDown', 'ArrowUp', 'j', 'k'].includes(e.key) && rows.length) {
        e.preventDefault();
        const cur = rows.findIndex(r => r === document.activeElement || r.contains(document.activeElement));
        const dir = (e.key === 'ArrowDown' || e.key === 'j') ? 1 : -1;
        const next = cur === -1 ? (dir > 0 ? 0 : rows.length - 1) : (cur + dir + rows.length) % rows.length;
        rows[next].focus();
        rows[next].scrollIntoView({ block: 'nearest' });
        return;
      }

      const row = rows.find(r => r === document.activeElement || r.contains(document.activeElement));
      if (!row) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        row.querySelector('.was-info')?.click();
      } else if (!row.classList.contains('was-anon') &&
        (e.key.toLowerCase() === 'r' || e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        const btns = row.querySelectorAll('.was-icon-btn');
        (e.key.toLowerCase() === 'r' ? btns[0] : btns[1])?.click();
      }
    }, true);
  }

  // ------------------------------------------------------------------
  // Init
  // ------------------------------------------------------------------
  async function waitForLogin() {
    const start = Date.now();
    while (Date.now() - start < CONFIG.loginWaitMs) {
      if (await isLoggedIn()) return true;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    return false;
  }

  function startRefreshLoop() {
    const tick = async () => {
      if (busy || document.hidden || isLocked() || !vaultReady) return;
      try {
        if (!await isLoggedIn()) return;
        const active = profiles.find(p => p.id === activeId);
        if (!active) await captureActive();
        else if (Date.now() - lastCaptureAt >= CONFIG.refreshIntervalMs) await captureActive(true);
        currentLabel = profiles.find(p => p.id === activeId)?.label || currentLabel;
        render();
      } catch (e) {
        console.warn('[WAS] Refresh failed', e);
      }
    };
    setInterval(tick, CONFIG.refreshIntervalMs);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  }

  let initStarted = false;
  let loginCaptureRunning = false;

  async function runLoginCapture() {
    if (loginCaptureRunning || isLocked()) return;
    loginCaptureRunning = true;
    try {
      // Capture the current signed-in session on load (including right after QR scan).
      if (await waitForLogin()) {
        if (isLocked()) return;
        const profile = await captureActive();
        currentLabel = profile?.label || profiles.find(p => p.id === activeId)?.label || currentLabel;
        render();
      }
    } catch (e) {
      console.warn('[WAS] Login capture failed', e);
    } finally {
      loginCaptureRunning = false;
    }
  }

  async function onVaultUnlocked() {
    if (isLocked()) {
      render();
      return;
    }
    vaultReady = true;
    const active = profiles.find(p => p.id === activeId);
    currentLabel = active?.label || currentLabel;
    render();
    // Wait for the chat list in the background so unlock stays responsive.
    runLoginCapture();
  }

  async function startInit() {
    if (initStarted) return;
    initStarted = true;
    try {
      if (!globalThis.crypto?.subtle || typeof indexedDB === 'undefined') {
        showBanner('WhatsApp Account Switcher — browser unsupported',
          'This script needs WebCrypto (crypto.subtle) and IndexedDB. Open WhatsApp Web over HTTPS in a modern browser.');
        return;
      }
      addStyle();
      await initVault();
      await loadState();
      buildUI();
      bindShortcuts();
      hideBanner();

      const pendingToast = sessionStorage.getItem(CONFIG.toastKey);
      if (pendingToast) {
        sessionStorage.removeItem(CONFIG.toastKey);
        setTimeout(() => toast(pendingToast, 'ok'), 300);
      }

      const active = profiles.find(p => p.id === activeId);
      currentLabel = active?.label || null;
      render();
      if (!isLocked()) await onVaultUnlocked();
      else render();
      startRefreshLoop();
    } catch (e) {
      console.error('[WAS] Init failed', e);
      showErrorBanner(e);
    }
  }

  installSwitchGuard();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => startInit(), { once: true });
  } else {
    startInit();
  }
})();
