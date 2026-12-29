// ==UserScript==
// @name         Reddit Account Switcher
// @namespace    https://github.com/Diegiwg/my-userscripts
// @version      1.3.1
// @description  Save multiple Reddit sessions and switch accounts in one click, without logging out. Optional passphrase protection; requires Tampermonkey BETA or Violentmonkey with HttpOnly cookie access.
// @author       Diegiwg
// @match        https://*.reddit.com/*
// @match        https://reddit.com/*
// @icon         https://www.redditstatic.com/shreddit/assets/favicon/64x64.png
// @license      MIT
// @updateURL    https://raw.githubusercontent.com/Diegiwg/my-userscripts/main/reddit/reddit-account-switcher.user.js
// @downloadURL  https://raw.githubusercontent.com/Diegiwg/my-userscripts/main/reddit/reddit-account-switcher.user.js
// @grant        GM_cookie
// @grant        GM_info
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @noframes
// ==/UserScript==

// All data stays local in the userscript manager (AES-GCM encrypted cookies;
// optional passphrase-derived key). No external requests, analytics, or credential collection.
(() => {
  'use strict';

  const CONFIG = {
    profilesKey: 'ras-profiles',
    vaultKey: 'ras-vault-key',
    vaultMetaKey: 'ras-vault-meta',
    // sessionStorage cache of the unwrapped vault key (cleared on Lock/tab close;
    // readable by other scripts on this origin while the vault is unlocked).
    sessionVaultKey: 'ras-vault-session',
    activeKey: 'ras-active',
    skipCaptureKey: 'ras-skip-capture',
    channelName: 'ras-switch',
    kdfIterations: 600000,
    minPassphraseLength: 8,
    // Let the "Switched..." toast render before the page reloads.
    reloadDelayMs: 350,
    toastMs: 3200,
    // Reddit rotates token_v2 without navigation; refresh the active snapshot periodically.
    refreshIntervalMs: 300000,
    // GM_cookie.list is per-URL; enumerate hosts so host-only and subdomain cookies are all captured.
    cookieUrls: [
      'https://www.reddit.com/',
      'https://reddit.com/',
      'https://old.reddit.com/',
      'https://new.reddit.com/',
      'https://sh.reddit.com/',
      'https://np.reddit.com/',
      'https://mod.reddit.com/',
      'https://ads.reddit.com/',
      'https://oauth.reddit.com/',
      'https://gateway.reddit.com/',
    ],
    // All auth-related cookies are snapshotted; only reddit_session proves a real
    // login (token_v2/token/d2_token can also be issued to logged-out visitors).
    authCookies: ['reddit_session', 'token_v2', 'token', 'd2_token'],
    sessionCookies: ['reddit_session'],
  };

  // ------------------------------------------------------------------
  // Manager storage (GM_* key-value DB) + local AES-GCM vault
  // ------------------------------------------------------------------
  function readStore(key, fallback) {
    try {
      const raw = GM_getValue(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (e) {
      console.warn('[RAS] Could not read', key, e);
      return fallback;
    }
  }

  function writeStore(key, value) {
    GM_setValue(key, JSON.stringify(value));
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
  // The same AES-GCM vault key encrypts saved cookies. In passphrase mode it
  // is wrapped under a PBKDF2-HMAC-SHA-256 KEK (600,000 iterations, 16-byte salt);
  // the unwrapped key is held in closure memory and cached in sessionStorage
  // (ras-vault-session) so reloads during account switches do not re-prompt.
  // Other scripts on reddit.com can read sessionStorage while unlocked, so Lock
  // clears both the cache and the in-memory key.
  const VAULT_VERSION = 2;
  const VAULT_CHECK = 'ras-vault-key-check';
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

  function ensureDeviceKeyRaw() {
    let raw = readStore(CONFIG.vaultKey, null);
    if (typeof raw !== 'string' || !raw) {
      raw = toB64(crypto.getRandomValues(new Uint8Array(32)));
      writeStore(CONFIG.vaultKey, raw);
    }
    return raw;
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
    const stored = readStore(CONFIG.vaultMetaKey, null);
    vaultMeta = isValidVaultMeta(stored) ? stored : null;
    vaultKeyRaw = null;
    vaultKeyPromise = null;
    if (!vaultMeta) {
      vaultKeyRaw = ensureDeviceKeyRaw();
      return;
    }
    const cached = readSessionCache();
    if (cached && cached.fp === vaultFingerprint(vaultMeta) && await verifyVaultKey(vaultMeta, cached.key)) {
      vaultKeyRaw = cached.key;
      vaultKeyPromise = importVaultKey(cached.key);
      vaultKeyPromise.catch(() => {});
      // Clean up a device key left behind by an interrupted enable/disable.
      if (readStore(CONFIG.vaultKey, null) != null) writeStore(CONFIG.vaultKey, null);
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
    if (readStore(CONFIG.vaultKey, null) != null) writeStore(CONFIG.vaultKey, null);
    return rawB64;
  }

  async function enablePassphrase(passphrase) {
    if (vaultMeta) throw new Error('Passphrase protection is already enabled.');
    if (!vaultKeyRaw) throw new Error('Vault is locked.');
    const meta = await makePassphraseMeta(vaultKeyRaw, passphrase);
    // Write the wrapped config before removing the device key so a crash
    // never leaves the vault without a recoverable key.
    writeStore(CONFIG.vaultMetaKey, meta);
    setUnlockedVaultKey(meta, vaultKeyRaw);
    writeStore(CONFIG.vaultKey, null);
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
    // A single GM_setValue replaces the wrapped key atomically.
    writeStore(CONFIG.vaultMetaKey, meta);
    setUnlockedVaultKey(meta, rawB64);
  }

  async function disablePassphrase() {
    if (!vaultMeta) throw new Error('Passphrase protection is not enabled.');
    if (!vaultKeyRaw) throw new Error('Unlock the vault before disabling the passphrase.');
    // Write the device key first; if interrupted, the passphrase meta still
    // wins and the leftover device key is removed on the next unlock.
    writeStore(CONFIG.vaultKey, vaultKeyRaw);
    writeStore(CONFIG.vaultMetaKey, null);
    vaultMeta = null;
    clearSessionCache();
    vaultKeyPromise = importVaultKey(vaultKeyRaw);
    vaultKeyPromise.catch(() => {});
  }

  async function resetVault() {
    profiles = [];
    cookieCache.clear();
    activeId = null;
    writeStore(CONFIG.profilesKey, []);
    writeStore(CONFIG.activeKey, null);
    writeStore(CONFIG.skipCaptureKey, true);
    writeStore(CONFIG.vaultMetaKey, null);
    const raw = toB64(crypto.getRandomValues(new Uint8Array(32)));
    writeStore(CONFIG.vaultKey, raw);
    vaultMeta = null;
    vaultKeyRaw = raw;
    vaultKeyPromise = importVaultKey(raw);
    vaultKeyPromise.catch(() => {});
    clearSessionCache();
    vaultReady = false;
  }

  function lockVault() {
    if (!vaultMeta) return;
    vaultKeyRaw = null;
    vaultKeyPromise = null;
    cookieCache.clear();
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

  // Cookies are encrypted at rest so the manager's storage viewer does not
  // show plain session tokens. In the default mode the key lives in the same
  // local storage (protects against casual inspection/backups, not full browser
  // access). Passphrase mode protects an offline copy of the vault instead.
  async function encryptCookies(cookies) {
    const key = await getVaultKey();
    return encryptBytes(key, encoder.encode(JSON.stringify(cookies)));
  }

  async function decryptCookies(enc) {
    if (!enc) return [];
    const key = await getVaultKey();
    return JSON.parse(decoder.decode(await decryptBytes(key, enc)));
  }

  const storedProfiles = readStore(CONFIG.profilesKey, []);
  let profiles = Array.isArray(storedProfiles) ? storedProfiles : [];
  let activeId = readStore(CONFIG.activeKey, null);
  let busy = false;
  const cookieCache = new Map(); // profile.id -> decrypted cookies

  function saveProfiles() {
    writeStore(CONFIG.profilesKey, profiles);
  }

  async function loadProfileCookies() {
    const valid = [];
    let dropped = 0;
    for (const p of profiles) {
      try {
        const cookies = await decryptCookies(p.encCookies);
        // Drop logged-out snapshots: no reddit_session, or auto-named with no
        // detected username while the current page is logged out.
        const junk = !hasAuth(cookies) ||
          (p.username == null && /^Account \d+$/.test(p.label) && !isLoggedInDom());
        if (junk) {
          dropped++;
          continue;
        }
        valid.push(p);
        cookieCache.set(p.id, cookies);
      } catch (e) {
        console.warn('[RAS] Could not decrypt profile', p.label, e);
        valid.push(p);
        cookieCache.set(p.id, []);
      }
    }
    if (dropped) {
      profiles = valid;
      saveProfiles();
    }
    return dropped;
  }

  function profileCookies(profile) {
    return cookieCache.get(profile.id) || [];
  }

  async function setProfileCookies(profile, cookies) {
    profile.encCookies = await encryptCookies(cookies);
    profile.savedAt = Date.now();
    cookieCache.set(profile.id, cookies);
  }

  // ------------------------------------------------------------------
  // GM_cookie wrappers (callback API on TM/VM, promise API where available)
  // ------------------------------------------------------------------
  function cookieApi(method, details) {
    if (typeof GM_cookie !== 'undefined' && GM_cookie && typeof GM_cookie[method] === 'function') {
      return new Promise((resolve, reject) => {
        let settled = false;
        const done = (result, error) => {
          if (settled) return;
          settled = true;
          if (error) reject(new Error(typeof error === 'string' ? error : JSON.stringify(error)));
          else resolve(result);
        };
        try {
          GM_cookie[method](details, done);
        } catch (e) {
          done(null, e);
        }
      });
    }
    if (typeof GM !== 'undefined' && GM.cookie && typeof GM.cookie[method] === 'function') {
      return Promise.resolve(GM.cookie[method](details));
    }
    return Promise.reject(new Error(
      'GM_cookie is not available. Install Tampermonkey or Violentmonkey and enable cookie access.'
    ));
  }

  function normalizeCookie(c, sourceHost) {
    return {
      name: c.name,
      value: c.value,
      // Host-only cookies may omit domain; keep the host we queried so restoring targets the right one.
      domain: (c.domain || sourceHost || '').replace(/^\./, ''),
      path: c.path || '/',
      secure: !!c.secure,
      httpOnly: !!c.httpOnly,
      session: !!c.session,
      expirationDate: typeof c.expirationDate === 'number' ? c.expirationDate : undefined,
    };
  }

  function isRedditCookie(c) {
    return /(^|\.)reddit\.com$/i.test(c.domain);
  }

  function cookieKey(c) {
    return `${c.name}|${c.domain || ''}|${c.path || '/'}`;
  }

  function cookieUrl(c) {
    return `https://${c.domain || 'www.reddit.com'}${c.path || '/'}`;
  }

  async function listRedditCookies() {
    const found = new Map();
    const add = (list, sourceHost) => {
      for (const raw of list || []) {
        const c = normalizeCookie(raw, sourceHost);
        if (!c.name || !isRedditCookie(c)) continue;
        if (!found.has(cookieKey(c))) found.set(cookieKey(c), c);
      }
    };

    let firstError = null;
    for (const url of CONFIG.cookieUrls) {
      try {
        add(await cookieApi('list', { url }), new URL(url).hostname);
      } catch (e) {
        if (!firstError) firstError = e;
      }
    }
    // Domain query catches subdomains outside cookieUrls.
    try {
      add(await cookieApi('list', { domain: 'reddit.com' }), 'reddit.com');
    } catch (_) { /* optional on managers without domain filtering */ }

    if (found.size === 0 && firstError) throw firstError;
    return [...found.values()];
  }

  function buildSetDetails(c) {
    const details = {
      url: cookieUrl(c),
      name: c.name,
      value: c.value,
      path: c.path || '/',
      secure: !!c.secure,
      httpOnly: !!c.httpOnly,
    };
    if (c.domain) details.domain = c.domain;
    if (!c.session && typeof c.expirationDate === 'number' && c.expirationDate * 1000 > Date.now()) {
      details.expirationDate = c.expirationDate;
    }
    return details;
  }

  async function applyCookies(cookies) {
    let failed = 0;
    for (const c of cookies) {
      if (!c.session && typeof c.expirationDate === 'number' && c.expirationDate * 1000 <= Date.now()) {
        continue;
      }
      try {
        await cookieApi('set', buildSetDetails(c));
      } catch (e) {
        // Some managers reject httpOnly on set; fall back to a JS-readable cookie so switching still works.
        try {
          await cookieApi('set', { url: cookieUrl(c), name: c.name, value: c.value });
        } catch (e2) {
          console.warn('[RAS] Could not restore cookie', c.name, e, e2);
          failed++;
        }
      }
    }
    return failed;
  }

  async function clearRedditCookies() {
    for (const c of await listRedditCookies()) {
      try {
        await cookieApi('delete', { url: cookieUrl(c), name: c.name });
      } catch (e) {
        console.warn('[RAS] Could not delete cookie', c.name, e);
      }
    }
  }

  function isAuthCookie(c) {
    return CONFIG.authCookies.includes(c.name);
  }

  function hasAuth(cookies) {
    return cookies.some(c => CONFIG.sessionCookies.includes(c.name) && c.value);
  }

  function sessionSignature(cookies) {
    return cookies.filter(isAuthCookie).map(c => `${c.name}=${c.value}`).sort().join(';');
  }

  function findBySession(cookies) {
    const sig = sessionSignature(cookies);
    let match = profiles.find(p => sessionSignature(profileCookies(p)) === sig);
    if (match) return match;
    const sess = cookies.find(c => c.name === 'reddit_session')?.value;
    if (sess) {
      match = profiles.find(p => profileCookies(p).find(c => c.name === 'reddit_session')?.value === sess);
    }
    return match || null;
  }

  // ------------------------------------------------------------------
  // Current username detection
  // ------------------------------------------------------------------
  function domUsername() {
    // Current Reddit (shreddit) exposes the viewer on the root app element.
    const app = document.querySelector('shreddit-app[logged-in-username]');
    if (app?.getAttribute('logged-in-username')) return app.getAttribute('logged-in-username');

    const toast = document.querySelector('after-login-toast-dispatcher[username]');
    if (toast?.getAttribute('username')) return toast.getAttribute('username');

    const data = document.getElementById('data');
    if (data?.textContent?.startsWith('window.__r = ')) {
      try {
        const json = JSON.parse(data.textContent.replace('window.__r = ', '').replace(/;$/, ''));
        if (json?.state?.identity?.actor?.redditUsername) {
          return json.state.identity.actor.redditUsername;
        }
      } catch (_) { /* ignore */ }
    }

    const customNamed = document.querySelector(
      'shreddit-personal-menu[username], [data-testid="user-menu"][username]'
    );
    if (customNamed?.getAttribute('username')) return customNamed.getAttribute('username');

    for (const selector of [
      'shreddit-personal-menu', '[data-testid="user-menu"]',
      'shreddit-header', 'header', '#header',
    ]) {
      const link = document.querySelector(selector)?.querySelector('a[href^="/user/"], a[href^="/u/"]');
      const match = link?.getAttribute('href')?.match(/^\/(?:user|u)\/([^/?#]+)/i);
      if (match && match[1].toLowerCase() !== 'me') return decodeURIComponent(match[1]);
    }

    const avatarLink = document.querySelector('img[alt="User Avatar"]')?.closest('a[href*="/user/"]');
    const avatarMatch = avatarLink?.getAttribute('href')?.match(/\/(?:user|u)\/([^/?#]+)/i);
    if (avatarMatch && avatarMatch[1].toLowerCase() !== 'me') return decodeURIComponent(avatarMatch[1]);

    return null;
  }

  // #expand-user-drawer-button also exists when logged out; only these prove a login.
  function domAvatarUrl() {
    return document.querySelector('img[alt="User Avatar"]')?.src || null;
  }

  function isLoggedInDom() {
    return !!(domUsername() ||
      document.querySelector('shreddit-app[user-logged-in="true"], after-login-toast-dispatcher'));
  }

  async function detectUsername() {
    const fromDom = domUsername();
    if (fromDom) return fromDom;
    try {
      // /user/me/ 302-redirects to the signed-in profile, even when the DOM hides the name.
      const res = await fetch('/user/me/', { redirect: 'follow', credentials: 'same-origin' });
      const m = new URL(res.url).pathname.match(/^\/user\/([^/?#]+)/i);
      if (m && m[1].toLowerCase() !== 'me') return decodeURIComponent(m[1]);
    } catch (_) { /* ignore */ }
    return null;
  }

  // ------------------------------------------------------------------
  // Actions
  // ------------------------------------------------------------------
  function uid() {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  }

  function setActiveId(id) {
    activeId = id;
    writeStore(CONFIG.activeKey, id);
  }

  function resolveActive(cookies) {
    if (!hasAuth(cookies)) return null;
    const match = findBySession(cookies);
    if (match) return match.id;
    const stored = profiles.find(p => p.id === activeId);
    if (stored && profileCookies(stored).some(c =>
      isAuthCookie(c) && cookies.some(x => x.name === c.name && x.value === c.value)
    )) return stored.id;
    return null;
  }

  async function syncActiveCookies(cookies, id) {
    const profile = profiles.find(p => p.id === id);
    if (!profile) return;
    if (sessionSignature(profileCookies(profile)) !== sessionSignature(cookies)) {
      await setProfileCookies(profile, cookies);
      saveProfiles();
    }
  }

  function expiryDays(cookies) {
    const sess = cookies.find(c => c.name === 'reddit_session' && c.expirationDate);
    return sess ? Math.ceil((sess.expirationDate * 1000 - Date.now()) / 86400000) : null;
  }

  // ~2 weeks gives enough time to log in again before the ~180-day session dies.
  const EXPIRY_WARNING_DAYS = 14;

  function avatarNode(profile) {
    const box = el('div', 'ras-avatar', profile.avatarUrl ? null : (profile.label || '?')[0].toUpperCase());
    if (profile.avatarUrl) {
      const img = el('img');
      img.src = profile.avatarUrl;
      img.alt = profile.label || '';
      box.appendChild(img);
    }
    return box;
  }

  // A re-login issues a new reddit_session, so match by username too to
  // renew an expiring profile instead of creating a duplicate.
  async function upsertSession(cookies) {
    const [username, avatarUrl] = await Promise.all([detectUsername(), domAvatarUrl()]);
    const existing = findBySession(cookies) ||
      (username && profiles.find(p => p.username && p.username.toLowerCase() === username.toLowerCase()));
    if (existing) {
      await setProfileCookies(existing, cookies);
      existing.username = username || existing.username;
      existing.avatarUrl = avatarUrl || existing.avatarUrl;
      saveProfiles();
      return { profile: existing, refreshed: true, username };
    }
    const profile = {
      id: uid(),
      label: username || `Account ${profiles.length + 1}`,
      username,
      avatarUrl,
      savedAt: Date.now(),
    };
    await setProfileCookies(profile, cookies);
    profiles.push(profile);
    saveProfiles();
    return { profile, refreshed: false, username };
  }

  async function switchToProfile(id) {
    if (busy) return;
    const target = profiles.find(p => p.id === id);
    if (!target) {
      toast('Saved account not found.', 'err');
      return;
    }
    const targetCookies = profileCookies(target);
    if (!hasAuth(targetCookies)) {
      toast('This saved session has no authentication cookies.', 'err');
      return;
    }

    busy = true;
    setBusy(true, `Switching to ${target.label}…`, 'Saving current session and restoring cookies');
    await nextPaint();
    try {
      // Keep the outgoing session available so switching back is instant.
      // reddit_session is the stable identifier; token_v2 alone rotates too often to match a profile.
      const current = await listRedditCookies();
      if (hasAuth(current) && current.some(c => c.name === 'reddit_session')) {
        const existing = findBySession(current);
        if (existing) {
          await setProfileCookies(existing, current);
          existing.username = existing.username || await detectUsername();
        } else {
          const username = await detectUsername();
          const fresh = {
            id: uid(),
            label: username || `Account ${profiles.length + 1}`,
            username,
            savedAt: Date.now(),
          };
          await setProfileCookies(fresh, current);
          profiles.push(fresh);
        }
        saveProfiles();
      }

      await clearRedditCookies();
      // Abort instead of restoring into a mixed cookie jar if deletion was blocked.
      if (hasAuth(await listRedditCookies())) {
        throw new Error('Could not clear the active session. Enable HttpOnly cookie access in your userscript manager.');
      }

      const failed = await applyCookies(targetCookies);
      if (failed) {
        throw new Error(`${failed} cookie(s) could not be restored. Check manager cookie permissions.`);
      }

      setActiveId(target.id);
      channel?.postMessage({ type: 'switched', profileId: target.id });
      toast(`Switched to ${target.label} — reloading...`, 'ok');
      setTimeout(() => location.reload(), CONFIG.reloadDelayMs);
    } catch (e) {
      console.error('[RAS] Switch failed', e);
      toast(`Switch failed: ${e.message}`, 'err');
      showErrorBanner(e);
      setBusy(false);
    } finally {
      busy = false;
    }
  }

  async function goAnonymous() {
    if (busy) return;
    try {
      if (!hasAuth(await listRedditCookies())) {
        toast('Already anonymous.');
        return;
      }
    } catch (e) {
      toast(`Could not read cookies: ${e.message}`, 'err');
      showErrorBanner(e);
      return;
    }

    busy = true;
    setBusy(true, 'Signing out…', 'Clearing Reddit session');
    await nextPaint();
    try {
      await clearRedditCookies();
      if (hasAuth(await listRedditCookies())) {
        throw new Error('Could not clear the active session. Enable HttpOnly cookie access in your userscript manager.');
      }
      // Prevent the logout reload from auto-capturing guest cookies as an account.
      writeStore(CONFIG.skipCaptureKey, true);
      setActiveId(null);
      channel?.postMessage({ type: 'switched', profileId: null });
      toast('Signed out — reloading...', 'ok');
      setTimeout(() => location.reload(), CONFIG.reloadDelayMs);
    } catch (e) {
      toast(`Could not sign out: ${e.message}`, 'err');
      showErrorBanner(e);
      setBusy(false);
    } finally {
      busy = false;
    }
  }

  // BroadcastChannel notifies other open Reddit tabs on the same origin.
  const channel = typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel(CONFIG.channelName)
    : null;
  if (channel) {
    channel.addEventListener('message', (e) => {
      if (e.data?.type === 'switched') location.reload();
    });
  }

  // ------------------------------------------------------------------
  // UI
  // ------------------------------------------------------------------
  let ui = null;
  let currentUsername = null;

  function addStyle() {
    const style = document.createElement('style');
    style.id = 'ras-style';
    style.textContent = `
      :root {
        --ras-bg: #1b1b1d;
        --ras-card: #222225;
        --ras-border: #2f2f33;
        --ras-text: #eee;
        --ras-muted: #9a9aa0;
        --ras-note: #84848a;
        --ras-launch-bg: #161617;
        --ras-toast-bg: #161617;
        --ras-backdrop: rgba(0,0,0,.45);
        --ras-anon-avatar: #3a3a3f;
        --ras-focus: rgba(160,160,170,.6);
        --ras-active-bg: rgba(255,69,0,.14);
      }
      html.theme-light, :root[data-theme="light"] {
        --ras-bg: #ffffff;
        --ras-card: #f6f7f8;
        --ras-border: #d9dadd;
        --ras-text: #161617;
        --ras-muted: #576f76;
        --ras-note: #6b6d72;
        --ras-launch-bg: #ffffff;
        --ras-toast-bg: #ffffff;
        --ras-backdrop: rgba(0,0,0,.3);
        --ras-anon-avatar: #b8bcc0;
        --ras-focus: rgba(90,90,100,.45);
        --ras-active-bg: rgba(255,69,0,.1);
      }
      #ras-launch {
        position: fixed; right: 16px; bottom: 16px; z-index: 2147483645;
        width: 46px; height: 46px; border-radius: 50%; overflow: hidden;
        border: 1px solid #ff4500; background: var(--ras-launch-bg); color: #ff4500;
        font: 700 15px system-ui, sans-serif; cursor: pointer;
        box-shadow: 0 4px 18px rgba(0,0,0,.3);
        display: flex; align-items: center; justify-content: center; padding: 0;
      }
      #ras-launch img { width: 100%; height: 100%; object-fit: cover; }
      #ras-launch:hover { background: #ff4500; color: #fff; }
      #ras-backdrop {
        position: fixed; inset: 0; z-index: 2147483646;
        background: var(--ras-backdrop);
      }
      #ras-backdrop[hidden] { display: none; }
      #ras-panel {
        position: fixed; right: 16px; bottom: 76px; z-index: 2147483647;
        width: 340px; max-width: calc(100vw - 32px);
        height: 460px; max-height: calc(100vh - 102px);
        display: flex; flex-direction: column;
        background: var(--ras-bg); color: var(--ras-text);
        border: 1px solid var(--ras-border); border-radius: 14px;
        box-shadow: 0 12px 40px rgba(0,0,0,.35);
        font: 13px system-ui, sans-serif; padding: 18px;
      }
      #ras-panel[hidden] { display: none; }
      #ras-panel:focus { outline: none; }
      .ras-head, .ras-status, .ras-section, .ras-note { flex: 0 0 auto; }
      #ras-list-wrap { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 4px 4px 4px 0; }
      .ras-account:focus-visible {
        outline: none; box-shadow: inset 0 0 0 2px var(--ras-focus);
      }
      #ras-close:focus-visible, .ras-icon-btn:focus-visible {
        outline: 2px solid #ff4500; outline-offset: 2px;
      }
      #ras-panel .ras-avatar, #ras-launch {
        border-radius: 50% !important; overflow: hidden !important; padding: 0 !important;
      }
      #ras-panel .ras-avatar img, #ras-launch img {
        display: block !important; width: 100% !important; height: 100% !important;
        max-width: none !important; max-height: none !important;
        object-fit: cover !important; border-radius: 0 !important; margin: 0 !important;
      }
      .ras-head { display: flex; align-items: center; justify-content: space-between; }
      .ras-title { font-size: 16px; font-weight: 700; color: #ff4500; }
      .ras-close { background: none; border: 0; color: var(--ras-muted); font-size: 20px; cursor: pointer; line-height: 1; }
      .ras-close:hover { color: var(--ras-text); }
      .ras-status { color: var(--ras-muted); font-size: 12px; margin: 8px 0 20px; }
      .ras-section { color: var(--ras-note); font-size: 11px; font-weight: 600; margin: 0 0 12px; text-transform: uppercase; letter-spacing: .06em; }
      .ras-account {
        display: flex; align-items: center; gap: 12px;
        padding: 12px; margin-bottom: 10px; border: 1px solid var(--ras-border);
        border-radius: 10px; background: var(--ras-card);
      }
      .ras-account.is-active { border-color: #ff4500; }
      .ras-avatar {
        width: 38px; height: 38px; border-radius: 50%; flex: 0 0 38px;
        display: flex; align-items: center; justify-content: center; overflow: hidden;
        background: #ff4500; color: #fff; font-weight: 700; font-size: 15px;
      }
      .ras-avatar img { width: 100%; height: 100%; object-fit: cover; }
      .ras-account.ras-anon .ras-avatar { background: var(--ras-anon-avatar); }
      .ras-info { flex: 1; min-width: 0; cursor: pointer; }
      .ras-label { font-size: 14px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .ras-meta { color: var(--ras-muted); font-size: 11px; margin-top: 6px; display: flex; align-items: center; gap: 8px; }
      .ras-dot { width: 7px; height: 7px; border-radius: 50%; flex: 0 0 7px; background: #22c55e; }
      .ras-account.is-expired .ras-dot { background: #ef4444; }
      .ras-active-tag {
        color: #ff4500; font-weight: 700; font-size: 10px;
        background: var(--ras-active-bg); border-radius: 4px; padding: 2px 6px;
      }
      .ras-account-btns { display: flex; gap: 6px; }
      .ras-icon-btn { background: none; border: 0; color: var(--ras-muted); cursor: pointer; font-size: 15px; line-height: 1; padding: 5px; }
      .ras-icon-btn:hover { color: #ff4500; }
      .ras-icon-btn:disabled { opacity: .5; cursor: not-allowed; }
      .ras-note { color: var(--ras-note); font-size: 10px; margin-top: 14px; line-height: 1.5; }
      .ras-vault { flex: 0 0 auto; border-top: 1px solid var(--ras-border); margin-top: 12px; padding-top: 10px; display: flex; flex-direction: column; gap: 8px; }
      .ras-vault[hidden] { display: none; }
      .ras-vault-label { color: var(--ras-muted); font-size: 11px; }
      .ras-vault-actions { display: flex; flex-wrap: wrap; gap: 6px; }
      .ras-vault-btn {
        background: var(--ras-card); color: var(--ras-text); border: 1px solid var(--ras-border);
        border-radius: 6px; padding: 5px 8px; font: 600 11px system-ui, sans-serif; cursor: pointer;
      }
      .ras-vault-btn:hover { border-color: #ff4500; }
      .ras-vault-btn.danger:hover { border-color: #d93900; color: #d93900; }
      .ras-vault-btn:focus-visible { outline: 2px solid #ff4500; outline-offset: 2px; }
      .ras-auth {
        flex: 1 1 auto; min-height: 0; overflow-y: auto; display: flex; flex-direction: column;
        gap: 10px; padding: 4px 0;
      }
      .ras-auth[hidden] { display: none; }
      .ras-auth-title { font-size: 14px; font-weight: 700; }
      .ras-auth-hint { color: var(--ras-muted); font-size: 11px; line-height: 1.45; }
      .ras-input {
        width: 100%; box-sizing: border-box; background: var(--ras-card); color: var(--ras-text);
        border: 1px solid var(--ras-border); border-radius: 8px; padding: 9px 10px;
        font: 13px system-ui, sans-serif;
      }
      .ras-input:focus { outline: 2px solid #ff4500; outline-offset: 1px; }
      .ras-input[hidden] { display: none; }
      .ras-auth-error { color: #ff6b4a; font-size: 11px; min-height: 14px; }
      .ras-auth-buttons { display: flex; gap: 8px; flex-wrap: wrap; }
      .ras-primary { background: #ff4500; color: #fff; border-color: #ff4500; }
      .ras-primary:hover { background: #e03e00; color: #fff; }
      .ras-toast {
        position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%);
        z-index: 2147483647; background: var(--ras-toast-bg); color: var(--ras-text);
        border: 1px solid #ff4500; border-radius: 8px; padding: 8px 14px;
        font: 12px system-ui, sans-serif; pointer-events: none;
        box-shadow: 0 6px 24px rgba(0,0,0,.3); max-width: calc(100vw - 32px);
      }
      .ras-toast.is-error { border-color: #d93900; }
      #ras-banner {
        position: fixed; top: 0; left: 0; right: 0; z-index: 2147483647;
        background: #2a1410; color: #ffe8e0; border-bottom: 2px solid #ff4500;
        padding: 10px 16px; box-shadow: 0 4px 18px rgba(0,0,0,.6);
        font: 13px system-ui, sans-serif; display: flex; align-items: center; gap: 12px;
      }
      #ras-banner .ras-banner-title { font-weight: 700; color: #ff7043; }
      #ras-banner .ras-banner-msg { color: #f0d8d0; font-size: 12px; margin-top: 2px; line-height: 1.4; }
      #ras-banner .ras-banner-actions { margin-left: auto; display: flex; gap: 6px; flex: 0 0 auto; }
      #ras-banner button {
        background: #3a2018; color: #ffd5c2; border: 1px solid #ff4500;
        border-radius: 6px; padding: 5px 10px; cursor: pointer;
        font: 600 11px system-ui, sans-serif;
      }
      #ras-banner button:hover { background: #ff4500; color: #fff; }
      #ras-busy {
        position: fixed; inset: 0; z-index: 2147483647;
        background: rgba(0,0,0,.65); backdrop-filter: blur(2px);
        display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16px;
        cursor: wait; user-select: none;
        font: 14px system-ui, sans-serif; color: #eee;
      }
      #ras-busy[hidden] { display: none; }
      .ras-spinner {
        width: 44px; height: 44px; border-radius: 50%;
        border: 3px solid rgba(255,69,0,.25); border-top-color: #ff4500;
        animation: ras-spin .8s linear infinite;
      }
      .ras-busy-msg { font-weight: 600; letter-spacing: .01em; }
      .ras-busy-sub { color: #9a9aa0; font-size: 12px; margin-top: -8px; }
      @keyframes ras-spin { to { transform: rotate(360deg); } }
      @media (prefers-reduced-motion: reduce) {
        .ras-spinner { animation: ras-pulse 1.2s ease-in-out infinite; }
        @keyframes ras-pulse { 50% { opacity: .35; } }
      }
    `;
    document.head.appendChild(style);
  }

  function toast(message, kind) {
    const node = document.createElement('div');
    node.className = `ras-toast${kind === 'err' ? ' is-error' : ''}`;
    node.textContent = message;
    document.body.appendChild(node);
    setTimeout(() => node.remove(), CONFIG.toastMs);
  }

  // GM_info.scriptHandler is "Tampermonkey" on both stable and BETA, so the
  // banner targets the detected manager and asks for the exact setting to check.
  function managerLabel() {
    const info = typeof GM_info !== 'undefined' ? GM_info : null;
    const name = info?.scriptHandler || 'Unknown userscript manager';
    const version = info?.version || '';
    return `${name}${version ? ` ${version}` : ''}`;
  }

  function httpOnlyHelp() {
    const info = typeof GM_info !== 'undefined' ? GM_info : null;
    const handler = info?.scriptHandler || '';
    const version = info?.version || '';
    if (/violentmonkey/i.test(handler)) {
      return 'Enable "Allow HTTP-only cookies" in Violentmonkey settings (globally and for this script), then reload.';
    }
    if (/tampermonkey/i.test(handler)) {
      // Beta build numbers (5.6.x / 5.6.6242) distinguish Beta from stable (5.4.x).
      if (/^5\.[6-9]\./.test(version)) {
        return `Tampermonkey BETA ${version} is active, but GM_cookie returned no HttpOnly cookies. ` +
          'Check Advanced → Security → Allow scripts to access cookies → All, disable the other userscript manager, and reload.';
      }
      return 'Tampermonkey stable does not expose HttpOnly cookies via GM_cookie, even with ' +
        '"Allow scripts to access cookies: All". Install Tampermonkey BETA ' +
        '(gcalenpjmijncebpfijmoaglllgpjagf), keep that setting on All, and reload.';
    }
    return 'This manager must expose HttpOnly cookies through GM_cookie (Tampermonkey BETA or Violentmonkey with "Allow HTTP-only cookies"), then reload.';
  }

  let banner = null;

  function showBanner(title, message) {
    if (!banner) {
      banner = el('div');
      banner.id = 'ras-banner';
      const text = el('div');
      text.append(el('div', 'ras-banner-title', title), el('div', 'ras-banner-msg', message));
      const actions = el('div', 'ras-banner-actions');
      const retry = el('button', null, 'Retry');
      retry.addEventListener('click', verifyAccess);
      const close = el('button', null, '×');
      close.title = 'Dismiss';
      close.addEventListener('click', hideBanner);
      actions.append(retry, close);
      banner.append(text, actions);
      document.body.prepend(banner);
    } else {
      banner.querySelector('.ras-banner-title').textContent = title;
      banner.querySelector('.ras-banner-msg').textContent = message;
    }
  }

  function hideBanner() {
    banner?.remove();
    banner = null;
  }

  function showErrorBanner(err) {
    const msg = String(err?.message || err || 'Unknown error.');
    if (/GM_cookie is not available/i.test(msg)) {
      showBanner(
        'Reddit Account Switcher — unsupported userscript manager',
        'GM_cookie is required to read Reddit session cookies. Install Tampermonkey or Violentmonkey (v2.35.1+) and reload.'
      );
    } else if (/HttpOnly|Could not clear|could not be restored|Could not read cookies|cookie access/i.test(msg)) {
      showBanner(
        'Reddit Account Switcher — cookie access blocked',
        `Detected: ${managerLabel()}. ${httpOnlyHelp()}`
      );
    } else {
      showBanner('Reddit Account Switcher — error', msg);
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
    // Let the spinner paint before cookie operations start.
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function buildUI() {
    const backdrop = el('div');
    backdrop.id = 'ras-backdrop';
    backdrop.hidden = true;

    const launch = el('button');
    launch.id = 'ras-launch';
    launch.title = 'Reddit Account Switcher (Alt+A)';
    launch.textContent = 'RS';

    const panel = el('div');
    panel.id = 'ras-panel';
    panel.tabIndex = -1;
    panel.hidden = true;

    const head = el('div', 'ras-head');
    head.appendChild(el('span', 'ras-title', 'Account Switcher'));
    const close = el('button', 'ras-close', '×');
    close.title = 'Close';
    head.appendChild(close);
    panel.appendChild(head);

    const status = el('div', 'ras-status');
    panel.appendChild(status);
    const section = el('div', 'ras-section', 'Saved accounts');
    panel.appendChild(section);

    const listWrap = el('div');
    listWrap.id = 'ras-list-wrap';
    const list = el('div');
    listWrap.appendChild(list);
    panel.appendChild(listWrap);

    const authForm = el('form', 'ras-auth');
    authForm.hidden = true;
    const authTitle = el('div', 'ras-auth-title');
    const authHint = el('div', 'ras-auth-hint');
    const authOld = el('input', 'ras-input');
    authOld.type = 'password';
    authOld.placeholder = 'Passphrase';
    authOld.autocomplete = 'current-password';
    const authNew = el('input', 'ras-input');
    authNew.type = 'password';
    authNew.placeholder = 'New passphrase';
    authNew.autocomplete = 'new-password';
    const authConfirm = el('input', 'ras-input');
    authConfirm.type = 'password';
    authConfirm.placeholder = 'Confirm new passphrase';
    authConfirm.autocomplete = 'new-password';
    const authError = el('div', 'ras-auth-error');
    authError.setAttribute('role', 'alert');
    const authButtons = el('div', 'ras-auth-buttons');
    const authSubmit = el('button', 'ras-vault-btn ras-primary', 'Unlock');
    authSubmit.type = 'submit';
    const authCancel = el('button', 'ras-vault-btn', 'Cancel');
    authCancel.type = 'button';
    const authReset = el('button', 'ras-vault-btn danger', 'Forgot passphrase? Reset vault');
    authReset.type = 'button';
    authButtons.append(authSubmit, authCancel, authReset);
    authForm.append(authTitle, authHint, authOld, authNew, authConfirm, authError, authButtons);
    panel.appendChild(authForm);

    const vaultBox = el('div', 'ras-vault');
    const vaultLabel = el('div', 'ras-vault-label');
    const vaultActions = el('div', 'ras-vault-actions');
    vaultBox.append(vaultLabel, vaultActions);
    panel.appendChild(vaultBox);

    const note = el('div', 'ras-note');
    panel.appendChild(note);

    const busyOverlay = el('div');
    busyOverlay.id = 'ras-busy';
    busyOverlay.hidden = true;
    const spinner = el('div', 'ras-spinner');
    const busyMsg = el('div', 'ras-busy-msg', 'Switching…');
    const busySub = el('div', 'ras-busy-sub', 'Saving session and reloading page');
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
      if (!confirm('Reset vault? All saved accounts and sessions will be permanently deleted. Your passphrase cannot be recovered.')) return;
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
      ? `Enter your passphrase. It is never stored; the unwrapped key is cached in this tab's sessionStorage until you lock it or close the tab, and other scripts on reddit.com can read it while unlocked.`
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
      const button = el('button', `ras-vault-btn${className ? ` ${className}` : ''}`, label);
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
      ui.launch.textContent = active ? (active.label?.[0]?.toUpperCase() || 'RS') : 'RS';
    }
    ui.launch.title = locked
      ? 'Reddit Account Switcher (Alt+A) — vault locked'
      : 'Reddit Account Switcher (Alt+A)';
    const statusName = currentUsername ? `Active: u/${currentUsername}` : active ? `Active: ${active.label}` : 'Anonymous';
    ui.status.textContent = `${statusName} · ${profiles.length} saved${locked ? ' · vault locked' : ''}`;

    const mode = locked ? 'unlock' : authMode;
    const showForm = !!mode;
    ui.section.hidden = locked || showForm;
    ui.listWrap.hidden = locked || showForm;
    ui.vaultBox.hidden = locked || showForm;
    ui.authForm.hidden = !showForm;
    ui.note.textContent = isPassphraseMode()
      ? (locked
        ? 'Saved sessions are encrypted and locked. Metadata and live browser cookies are not protected by this vault.'
        : 'Saved sessions are encrypted with a passphrase-derived key. The unlocked key is cached in sessionStorage for this tab; profile metadata and live browser cookies are not protected.')
      : 'Saved sessions are encrypted with a key stored in this manager. This hides tokens from casual inspection, not from full access to this browser profile.';

    if (showForm) {
      configureAuthForm(mode);
      ui.list.replaceChildren();
      return;
    }
    renderVaultControls();

    ui.list.replaceChildren();
    for (const profile of profiles) {
      const days = expiryDays(profileCookies(profile));
      const expired = days != null && days <= 0;
      const row = el('div', `ras-account${profile.id === activeId ? ' is-active' : ''}${expired ? ' is-expired' : ''}`);
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      const info = el('div', 'ras-info');
      const meta = el('div', 'ras-meta');
      if (profile.id === activeId) meta.appendChild(el('span', 'ras-active-tag', 'ACTIVE'));
      meta.appendChild(el('span', 'ras-dot'));
      meta.appendChild(document.createTextNode(
        expired ? 'Expired — log in again' : days != null ? `Valid · ${days}d left` : 'Valid'
      ));
      info.append(el('div', 'ras-label', profile.label), meta);
      info.title = 'Click to switch';
      info.addEventListener('click', () => switchToProfile(profile.id));

      const btns = el('div', 'ras-account-btns');
      const rename = el('button', 'ras-icon-btn', '✎');
      rename.title = 'Rename';
      rename.addEventListener('click', (e) => {
        e.stopPropagation();
        const next = prompt('Account label:', profile.label);
        if (next == null || !next.trim()) return;
        profile.label = next.trim();
        saveProfiles();
        render();
      });
      const remove = el('button', 'ras-icon-btn', '🗑');
      remove.title = 'Delete';
      remove.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!confirm(`Delete "${profile.label}"?`)) return;
        profiles = profiles.filter(p => p.id !== profile.id);
        cookieCache.delete(profile.id);
        if (activeId === profile.id) setActiveId(null);
        saveProfiles();
        render();
      });
      btns.append(rename, remove);
      row.append(avatarNode(profile), info, btns);
      ui.list.appendChild(row);
    }

    const anon = el('div', `ras-account ras-anon${!activeId ? ' is-active' : ''}`);
    anon.tabIndex = 0;
    anon.setAttribute('role', 'button');
    const anonInfo = el('div', 'ras-info');
    anonInfo.append(
      el('div', 'ras-label', 'Anonymous'),
      el('div', 'ras-meta', !activeId ? 'ACTIVE · Sign out of Reddit' : 'Sign out of Reddit')
    );
    anonInfo.title = 'Log out of Reddit';
    anonInfo.addEventListener('click', goAnonymous);
    anon.append(el('div', 'ras-avatar', '?'), anonInfo);
    ui.list.appendChild(anon);
  }

  let previousFocus = null;
  let inertNodes = [];

  function openPanel() {
    if (!ui || !ui.panel.hidden) return;
    previousFocus = document.activeElement;
    // Make the rest of the page unreachable by keyboard and pointer while open.
    inertNodes = [...document.body.children].filter(n =>
      n !== ui.backdrop && n !== ui.panel && n !== ui.busyOverlay &&
      n.id !== 'ras-banner' && !n.classList?.contains('ras-toast')
    );
    for (const n of inertNodes) n.inert = true;
    ui.backdrop.hidden = false;
    ui.panel.hidden = false;
    document.body.style.overflow = 'hidden';
    render();
    if (isLocked()) {
      focusAuthInput();
    } else {
      ui.panel.focus();
      detectUsername().then(name => {
        currentUsername = name;
        render();
      });
    }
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

  function bindShortcuts() {
    // Capture phase so no key reaches Reddit while the panel is open.
    window.addEventListener('keydown', (e) => {
      if (!ui) return;
      if (busy) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (ui.panel.hidden) {
        if (!e.altKey || e.ctrlKey || e.metaKey || e.key.toLowerCase() !== 'a') return;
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
      const rows = [...ui.list.querySelectorAll('.ras-account')];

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
        row.querySelector('.ras-info')?.click();
      } else if (!row.classList.contains('ras-anon') &&
        (e.key.toLowerCase() === 'r' || e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        const btns = row.querySelectorAll('.ras-icon-btn');
        (e.key.toLowerCase() === 'r' ? btns[0] : btns[1])?.click();
      }
    }, true);
  }

  // ------------------------------------------------------------------
  // Init
  // ------------------------------------------------------------------
  async function verifyAccess() {
    if (isLocked()) return [];
    try {
      if (!globalThis.crypto?.subtle) {
        showBanner(
          'Reddit Account Switcher — browser unsupported',
          'crypto.subtle (WebCrypto) is unavailable. Open Reddit over HTTPS in a modern browser.'
        );
        return;
      }
      const dropped = await loadProfileCookies();
      const skipCapture = readStore(CONFIG.skipCaptureKey, false);
      if (skipCapture) writeStore(CONFIG.skipCaptureKey, false);
      if (dropped) toast(`Removed ${dropped} invalid session(s).`, 'err');
      currentUsername = null;
      const cookies = await listRedditCookies();
      if (!hasAuth(cookies) && isLoggedInDom()) {
        showBanner(
          'Reddit Account Switcher — HttpOnly cookies not visible',
          `Detected: ${managerLabel()} · ${cookies.length} Reddit cookie(s) visible, none of reddit_session/token_v2. ${httpOnlyHelp()}`
        );
      } else {
        hideBanner();
      }
      activeId = resolveActive(cookies);
      if (!activeId && !skipCapture && hasAuth(cookies) && isLoggedInDom()) {
        // Capture any signed-in session on page load, without a manual click.
        // Both the session cookie and a logged-in DOM are required: Reddit sets
        // guest tokens on logged-out pages.
        const { profile, refreshed, username } = await upsertSession(cookies);
        activeId = profile.id;
        currentUsername = username;
        if (!refreshed) toast(`Auto-saved ${profile.label}`, 'ok');
      }
      writeStore(CONFIG.activeKey, activeId);
      if (activeId) {
        await syncActiveCookies(cookies, activeId);
        const avatarUrl = domAvatarUrl();
        const activeProfile = profiles.find(p => p.id === activeId);
        if (avatarUrl && activeProfile && activeProfile.avatarUrl !== avatarUrl) {
          activeProfile.avatarUrl = avatarUrl;
          saveProfiles();
        }
      }
      currentUsername = currentUsername || await detectUsername();
      render();
      const active = profiles.find(p => p.id === activeId);
      const days = active ? expiryDays(profileCookies(active)) : null;
      if (days != null && days <= EXPIRY_WARNING_DAYS) {
        toast(days <= 0
          ? `${active.label}'s session expired — log in again to renew it.`
          : `${active.label}'s session expires in ${days}d — log in again soon.`, 'err');
      }
      return cookies;
    } catch (e) {
      console.error('[RAS] Cookie access check failed', e);
      showErrorBanner(e);
      return [];
    }
  }

  async function onVaultUnlocked() {
    if (isLocked()) {
      render();
      return;
    }
    vaultReady = true;
    await verifyAccess();
    render();
  }

  function startRefreshLoop() {
    const tick = async () => {
      if (isLocked() || !vaultReady) return;
      try {
        const cookies = await listRedditCookies();
        if (!hasAuth(cookies)) return;
        const id = resolveActive(cookies);
        if (id) await syncActiveCookies(cookies, id);
      } catch (e) {
        console.warn('[RAS] Refresh failed', e);
      }
    };
    setInterval(tick, CONFIG.refreshIntervalMs);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) tick();
    });
  }

  async function init() {
    addStyle();
    if (!globalThis.crypto?.subtle) {
      showBanner(
        'Reddit Account Switcher — browser unsupported',
        'crypto.subtle (WebCrypto) is unavailable. Open Reddit over HTTPS in a modern browser.'
      );
      return;
    }
    await initVault();
    buildUI();
    bindShortcuts();

    if (typeof GM_registerMenuCommand === 'function') {
      GM_registerMenuCommand('Open Reddit Account Switcher', openPanel);
      GM_registerMenuCommand('Lock vault', () => {
        if (!isPassphraseMode()) {
          toast('Passphrase protection is not enabled.', 'err');
          return;
        }
        lockVault();
        authMode = null;
        render();
        toast('Vault locked.', 'ok');
      });
    }

    if (!isLocked()) await onVaultUnlocked();
    else render();
    startRefreshLoop();
  }

  init();
})();
