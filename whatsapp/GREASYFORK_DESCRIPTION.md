# WhatsApp Account Switcher

Save multiple WhatsApp Web accounts and switch between them in one click, without scanning the QR code again. A single userscript inspired by *Reddit Multiple Accounts* / `reddit-account-switcher`, adapted to how WhatsApp Web actually stores its sessions.

## Features

- **Auto-capture** — scan the QR code with your phone as usual; once WhatsApp Web loads, the session (display name, phone number, profile picture and full local storage snapshot) is saved automatically. No manual save button.
- **One-click switching** — click a saved account in the panel to swap the entire account state and reload. The outgoing session is saved first, so switching back is instant. A full-screen spinner blocks clicks and keys until reload; other open WhatsApp Web tabs reload automatically.
- **Session + chat cache included** — saves localStorage, sessionStorage, cookies and all account IndexedDB databases (`wawc`, `wawc_db_enc`, `model-storage`, `signal-storage`, encrypted messages and keys), so your local chat history comes back with the account. Derived search/media caches are rebuilt instead of duplicated.
- **Anonymous** — sign out of WhatsApp Web in one click while keeping every saved account.
- **Rename / delete** — manage saved profiles with `✎` and `🗑`, and see each profile's last-saved age and approximate size.
- **Encrypted local vault** — serializable storage parts are AES-GCM encrypted before being written to a private local IndexedDB vault; binary records and `CryptoKey` objects stay as structured clones. Optional passphrase protection wraps the vault key with PBKDF2 via WebCrypto while keeping device-key mode as the default.
- **Keyboard-friendly modal** — `Alt+W` or the **WA** launcher button opens a theme-aware panel with `↑`/`↓` / `J`/`K` navigation, `Enter`/`Space` to switch, `R` to rename, `Delete`/`Backspace` to remove, `Tab` to cycle and `Esc` to close.

## Requirements

Works on **Tampermonkey** (stable or BETA), **Violentmonkey**, or any userscript manager supporting `@grant none` and `@run-at document-start`, in a modern browser with WebCrypto and IndexedDB. **No Tampermonkey BETA or `GM_cookie` is required** — WhatsApp Web does not authenticate with `HttpOnly` cookies.

## Usage

1. Install the script and open [web.whatsapp.com](https://web.whatsapp.com/).
2. Scan the QR code with your first account → it is captured automatically.
3. Click **Anonymous**, then scan the QR code with your second account → a second profile is added.
4. Open the panel with **WA** or **`Alt+W`** and click any saved account to switch.

## Limitations

- One active account at a time per browser profile: all tabs on `web.whatsapp.com` share origin storage. For simultaneous accounts, use separate browser profiles or Firefox Multi-Account Containers.
- Each profile duplicates WhatsApp's local chat cache (~10–50 MB each); delete old profiles to free browser storage.
- Sessions can be revoked from the phone's *Linked devices* menu. Re-scan the QR code to renew an existing profile.
- Everything stays local in your browser: no external requests, analytics, servers, or password storage. By default the encryption key is stored in the same browser profile, so it protects against casual inspection but not against full browser-profile access. Optional passphrase mode (PBKDF2-derived key, unlocked per tab session) protects the vault against offline profile/export theft; IndexedDB structured clones, metadata and WhatsApp's live session remain unencrypted.

## Links

- **Source & issues:** https://github.com/Diegiwg/my-userscripts/tree/main/whatsapp
- **License:** MIT — https://github.com/Diegiwg/my-userscripts/blob/main/LICENSE
- **Direct install:** https://raw.githubusercontent.com/Diegiwg/my-userscripts/main/whatsapp/whatsapp-account-switcher.user.js
