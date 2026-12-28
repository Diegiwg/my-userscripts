# WhatsApp Account Switcher

Save several WhatsApp Web accounts and switch between them in one click, without scanning the QR code or logging out and back in. Inspired by [`reddit-account-switcher`](../reddit/README.md), adapted to WhatsApp Web's storage model (IndexedDB + localStorage, not cookies).

## Features

- **Auto-capture** — when a signed-in WhatsApp Web session is detected on page load (including right after scanning the QR code), the whole account state is saved automatically: display name, phone number, profile picture and a full snapshot of local origin storage. No manual save button.
- **One-click switching** — clicking a saved account swaps the outgoing session for the target session and reloads. The outgoing session is captured first, so switching back is instant. A full-screen spinner blocks all clicks and keystrokes until the page reloads (or until an error rolls back), and other open `web.whatsapp.com` tabs reload automatically via `BroadcastChannel`.
- **Full session + chat cache per account** — each profile stores localStorage, sessionStorage, cookies and every IndexedDB database that belongs to the account (`wawc`, `wawc_db_enc`, `model-storage`, `signal-storage`, `status-storage`, `worker-storage`, `offd-storage`, `persisted_queues`, …), including non-extractable `CryptoKey` objects and encrypted message history. Derived caches (`fts-storage`, `lru-media-storage-idb`) are cleared on switch and rebuilt by WhatsApp instead of being duplicated.
- **Anonymous** — one click to sign out of WhatsApp Web (clears site storage and reloads) while keeping all saved accounts.
- **Rename / delete** — `✎` and `🗑` buttons on each saved account.
- **Encrypted local vault** — snapshots are stored in a private IndexedDB database (`was-switcher-vault`) in the same origin; serializable parts (localStorage, sessionStorage, cookies) are encrypted with AES-GCM using a locally generated vault key. Binary values and `CryptoKey` records are kept as structured clones (IndexedDB cannot AES-encrypt a non-extractable `CryptoKey`). An **optional passphrase** (PBKDF2 via WebCrypto) wraps the vault key for stronger at-rest protection; see [Security and threat model](#security-and-threat-model).
- **Theme-aware modal** — fixed-height panel (460 px) with a scrollable account list following `prefers-color-scheme`, showing the profile photo on the launcher, an `ACTIVE` badge, last-saved age, approximate per-account size and a stale-session dot. While open, a backdrop plus `inert` block input to WhatsApp and focus is trapped inside the panel.

Open the panel with the **WA** button at the bottom-right, **`Alt+W`**, or by clicking the launcher.

### Keyboard controls

| Key | Action |
|---|---|
| `Alt+W` | Open the panel |
| `↑` / `↓` or `J` / `K` | Move between account rows and Anonymous |
| `Enter` / `Space` | Switch to the focused account (or sign out on Anonymous) |
| `R` | Rename the focused account |
| `Delete` / `Backspace` | Delete the focused account |
| `Tab` / `Shift+Tab` | Cycle controls |
| `Esc`, `×`, or backdrop click | Close and restore focus |

## Requirements

- **Tampermonkey** (stable or BETA), **Violentmonkey**, or any manager supporting `@grant none`, `@run-at document-start` and WebCrypto (`crypto.subtle`).
- **No `GM_cookie` / Tampermonkey BETA needed**: WhatsApp Web authentication lives in IndexedDB and localStorage, not in `HttpOnly` cookies (only `wa_web_lang_pref` / `wa_lang_pref` are cookies).
- A modern browser with `indexedDB.databases()` (Chrome/Edge/Firefox; on browsers without it, a built-in fallback list of known WhatsApp databases is used).

## Installation

Open `whatsapp-account-switcher.user.js` in your userscript manager, or use the raw URL:

```text
https://raw.githubusercontent.com/Diegiwg/my-userscripts/main/whatsapp/whatsapp-account-switcher.user.js
```

You can also import the local file from the Tampermonkey dashboard (`Utilities -> Import from file`) or the Violentmonkey dashboard. Install from the raw URL so `@updateURL`/`@downloadURL` automatic updates work; bump `@version` on every release.

**Important:** `@run-at document-start` and `@grant none` are required. The script runs in the page's JS context so it can install a `beforeunload`/`pagehide` capture guard before WhatsApp loads, preventing WhatsApp's own unload handler from flushing the outgoing session over the newly restored one. Managers that inject userscripts only in an isolated world may not support this guard reliably.

## Usage

1. Install the script and open [web.whatsapp.com](https://web.whatsapp.com/).
2. Scan the QR code with your first account's phone. Once the chat list loads, the account is captured automatically (`Auto-saved <name>` toast).
3. Click **Anonymous** to sign out, then scan the QR code with a second phone. It is captured as a second profile.
4. Open the panel with **WA** or `Alt+W` and click an account to switch. Re-logging in to an existing account updates that profile instead of creating a duplicate (matched by signature / phone number).

## Implementation notes

- `@grant none` + `@run-at document-start`: direct access to `localStorage`, `sessionStorage`, `indexedDB`, `document.cookie` and WhatsApp's unload listeners.
- **Vault** (`was-switcher-vault`, version 1): `profiles` (metadata), `snapshots` (full structured-clone snapshots + AES-GCM `encWeb`), `meta` (`activeId`, device `vaultKey` or passphrase `vaultMeta`). The decrypted web-storage object exists only in memory for the current unlocked tab; `snapshots` never stores plaintext web storage. In passphrase mode `meta.vaultMeta` holds the vault key wrapped under a PBKDF2-derived key (salt + 600,000 iterations); the unwrapped key is cached per tab in `sessionStorage` under `WASW_VAULT_SESSION`, which is reserved and excluded from account snapshots, restores, and sign-out clears. See the security section below.
- **Capture**: enumerates databases via `indexedDB.databases()` (excluding the vault and derived caches), then `getAllKeys()` + `getAll()` on each object store (excluding `logs` and `l10n`). `put(value, key)` is used for out-of-line key stores and `put(value)` for in-line (`keyPath`) stores, which otherwise throw `DataError`.
- **Restore**: clears localStorage, sessionStorage, JS-readable cookies and all site IndexedDB object stores, then re-inserts every saved record. A `sessionStorage` switch flag blocks WhatsApp's `beforeunload`/`pagehide` handlers until `location.reload()`, so the restored data is not overwritten before navigation. On failure, the outgoing snapshot is restored as a best-effort rollback.
- **Identity**: the own JID comes from `last-wid-md` (e.g. `<phone>:<device>@c.us`), the display name from the hashed pushname localStorage entry (or the "You" drawer), and the avatar from `WACachedProfilePicEURL`. The profile signature is a SHA-256 of the session id, own JID, LID, display name and `wawc.user` key set.
- **Auto-capture / refresh**: waits for a logged-in DOM (`[data-testid="chat-list"]`, `[aria-label*="Chat list"]`) plus a populated `wawc.user` store (up to 60 s), so logged-out QR pages are never saved as accounts. The active profile's snapshot is refreshed on page load, on tab visibility, and on a 5-minute timer (with a 60 s minimum interval between full captures).
- **BroadcastChannel** (`was-switch`) notifies other `web.whatsapp.com` tabs to reload after a switch or sign-out.

## Limits

- **One active account per browser profile.** `web.whatsapp.com` origin storage is shared by all tabs in the same browser profile; switching in one tab switches every tab. For truly simultaneous accounts, use separate browser profiles or Firefox Multi-Account Containers.
- **Storage duplication.** Each profile duplicates WhatsApp's local chat cache (typically ~10–50 MB per account, depending on history). Watch browser storage quota; delete old profiles to free space. `QuotaExceededError` is reported in a banner with a Retry button.
- **WhatsApp Web changes often.** Storage schemas and DOM selectors can change with WhatsApp releases. The vault records store names and key/value pairs; stores added by a newer WhatsApp version are left empty and stores removed are skipped. If an account fails to load after an update, re-link it via **Anonymous** → QR scan; auto-capture refreshes the matching profile.
- **Session revocation.** Linked devices can be revoked from the phone's *Linked devices* menu, or expire after long inactivity. Re-scan the QR code to renew; the profile is updated rather than duplicated.

## Security and threat model

A saved WhatsApp Web session is equivalent to a logged-in linked device: whoever holds its IndexedDB keys and tokens can read and send messages as that account until the device is unlinked from the phone. Treat vault data, browser profiles, and manager backups accordingly. Everything stays on your machine: no external requests, no analytics, no servers, no password storage.

- **What is encrypted.** The serializable parts of each snapshot — `localStorage`, `sessionStorage`, and JS-readable cookies — are encrypted with AES-256-GCM (random 12-byte IV per snapshot) before being stored in `was-switcher-vault`.
- **Default mode (zero-friction, device key).** On first use the script generates a random AES-256 vault key and stores it as a `CryptoKey` in `meta.vaultKey` in the same IndexedDB vault. This hides session tokens from casual DevTools inspection and casual snapshot viewing, but anyone with full read access to your browser profile / origin storage can use `meta.vaultKey` to decrypt the snapshots. It is an at-rest obfuscation layer, not protection against full profile access.
- **Optional passphrase mode.** Enable it from the panel. The vault key is wrapped (encrypted) using a key derived from your passphrase with WebCrypto **PBKDF2-HMAC-SHA-256** (600,000 iterations, random 16-byte salt) and stored in `meta.vaultMeta`; neither the passphrase nor the unwrapped key is persisted. Changing the passphrase rewraps the same vault key. This protects saved snapshots if someone obtains an offline copy of the browser profile or vault without the passphrase.
- **Unlocked key lifetime.** The unwrapped vault key is cached in this tab's `sessionStorage` (`WASW_VAULT_SESSION`) so reloads during account switches do not re-prompt. It is **per-tab**, never sent over `BroadcastChannel`, cleared by **Lock** and when the tab closes, and excluded from captured/restored snapshots and clear-on-sign-out. Browsers may restore `sessionStorage` after a crash/session restore. Because this script runs with `@grant none` in the page context, WhatsApp's own page scripts can read `sessionStorage`; a compromised page could read the cached key. **Lock** clears decrypted in-memory snapshots, the cached key, and pauses auto-capture/refresh until you unlock; switching and sign-out are disabled while locked. A new tab or cleared session requires the passphrase again.
- **Forgot passphrase.** It cannot be recovered: use **Forgot passphrase? Reset vault** to delete all saved profiles, snapshots and chat caches and start over. Your live WhatsApp Web login is not affected.
- **What is not encrypted.**
  - **IndexedDB records, binary values and non-extractable `CryptoKey` objects** inside account snapshots are stored as structured clones in plaintext (the browser cannot AES-GCM encrypt a non-extractable `CryptoKey`), so passphrase mode does not hide everything in the vault.
  - **Profile metadata** (labels, phone numbers, signature hashes, sizes, timestamps, avatar URLs) is stored in plaintext in `profiles`.
  - **The live WhatsApp session.** WhatsApp's own origin storage (IndexedDB/localStorage) is unprefixed by this vault and remains readable while you are logged in; files written by WhatsApp are not encrypted by this script.
- **What this does not protect against.** A live logged-in browser, an unlocked tab, a malicious extension or userscript with page/storage access, same-origin XSS/page scripts, memory inspection, keyloggers, or someone who can use your already-unlocked browser. Encrypting the vault does not prevent WhatsApp or the linked phone from sending/receiving messages, and it does not replace unlinking the device from your phone if a session leaks.
- **Tabs and sync.** `BroadcastChannel` (`was-switch`) only notifies other `web.whatsapp.com` tabs to reload after a switch/sign-out; it never sends keys, passphrases or snapshots.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| No auto-capture after QR scan | Wait for the chat list to finish loading (up to 60 s). Check the browser console for `[WAS]` warnings. |
| `Switch failed: ...` | A database was blocked or the quota was exceeded. Close other `web.whatsapp.com` tabs, free storage, and reload. The outgoing session is restored automatically on a failed switch. |
| `IndexedDB "<name>" is blocked` | Another tab or the service worker holds an old connection. Close other WhatsApp tabs and retry. |
| Profile shows `Saved Nd ago` in red | The session may have been revoked on the phone or expired. Click the profile to try, or **Anonymous** → QR scan to renew. |
| Two accounts appear for the same phone | Storage signature changed (e.g. browser migration). Rename/delete the stale profile. |

## Links

- **Source code & issues:** https://github.com/Diegiwg/my-userscripts/tree/main/whatsapp
- **License:** MIT — https://github.com/Diegiwg/my-userscripts/blob/main/LICENSE
- **Direct install (raw):** https://raw.githubusercontent.com/Diegiwg/my-userscripts/main/whatsapp/whatsapp-account-switcher.user.js
