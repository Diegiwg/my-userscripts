# Reddit Account Switcher

Switch between multiple Reddit accounts in one click, without logging out and typing your password every time. Inspired by the *Reddit Multiple Accounts* browser extension, implemented as a single userscript.

## Features

- **Auto-capture** — any signed-in session detected on a Reddit page load is saved automatically, with the username, profile picture, and full cookie snapshot. No manual "save" button: just log in using Reddit's own **Log In** button.
- **One-click switching** — click a saved account in the panel to swap cookies and reload. The outgoing session is saved first, so switching back is instant, and a full-screen spinner blocks clicks and keys until reload.
- **Anonymous** — one click to sign out of Reddit (clears Reddit cookies and reloads) while keeping your saved accounts.
- **Automatic cookie refresh** — the active account's cookies are refreshed on every page load, when the tab becomes visible, and every 5 minutes while a Reddit tab is open. Other open Reddit tabs on the same origin reload automatically via `BroadcastChannel`.
- **Validity at a glance** — each account shows a green `Valid · Nd left` or red `Expired — log in again` status, an `ACTIVE` badge, and its profile picture (also shown on the launcher button). No cookie-count clutter.
- **Theme-aware modal** — fixed-height panel with a scrollable account list that follows Reddit's dark/light theme. The Reddit `theme` cookie (`1` = light, `2` = dark) is part of every cookie snapshot, so your visual preference travels with each account.
- **Encrypted local storage** — sessions are encrypted with AES-GCM before being written to the userscript manager's storage, so tokens are not visible as plain text in its storage viewer. Optional passphrase protection wraps the vault key with PBKDF2 via WebCrypto while keeping device-key mode as the default; use it if your browser profile or manager backups may be copied.
- **Diagnostic banner** — if cookie access is blocked, a banner at the top of the page reports the detected userscript manager/version, the number of visible cookies, and manager-specific fix instructions.

## Requirements (important)

Reddit's session cookies (`reddit_session`, `token_v2`, `token`, `d2_token`) are **`HttpOnly`**, so `document.cookie` cannot read or write them. This script needs `GM_cookie` with `HttpOnly` access:

- **Tampermonkey BETA** (Chrome / Edge / Firefox) — **required** on Tampermonkey. Stable Tampermonkey does **not** expose `HttpOnly` cookies through `GM_cookie`, even with `Config Mode: Advanced → Security → Allow scripts to access cookies → All`. Install [Tampermonkey BETA](https://chromewebstore.google.com/detail/gcalenpjmijncebpfijmoaglllgpjagf) (extension ID `gcalenpjmijncebpfijmoaglllgpjagf`) and enable that setting in Beta. Disable any other userscript manager to avoid conflicting implementations.
- **Violentmonkey** v2.35.1+ — works on stable, but you must enable **Allow HTTP-only cookies** globally **and** for this script in Violentmonkey's settings.

Greasemonkey, Safari userscript managers, and managers without `GM_cookie` are **not supported**.

## Usage

1. Install the script and make sure `HttpOnly` cookie access is enabled as described above.
2. Open [reddit.com](https://www.reddit.com/) and log in with Reddit's own **Log In** button. The account is captured automatically on page load (`Auto-saved u/...` toast).
3. Repeat for each additional account: click **Anonymous** (sign out), log in with the next account, and it is captured automatically. Logging in again to an existing account refreshes that profile instead of creating a duplicate.
4. Open the panel with the **RS** button at the bottom-right, **`Alt+A`**, or the script's menu command in your userscript manager.
5. Click an account row to switch. Click **Anonymous** to sign out. Use `✎` to rename or `🗑` to delete a saved account.

### Keyboard controls

The panel is a modal: while open, a backdrop and `inert` block all mouse/keyboard interaction with Reddit, and focus is trapped inside the panel.

| Key | Action |
|---|---|
| `Alt+A` | Open the panel |
| `↑` / `↓` or `J` / `K` | Move between accounts and Anonymous |
| `Enter` / `Space` | Switch to the focused account (or sign out on Anonymous) |
| `R` | Rename the focused account |
| `Delete` / `Backspace` | Delete the focused account |
| `Tab` / `Shift+Tab` | Cycle controls |
| `Esc`, `×`, or backdrop click | Close and restore focus |

## Session lifetime and renewal

- `reddit_session` is a signed cookie with a **fixed ~180-day (181-day) lifetime** from login. Reddit does **not** extend it during normal browsing, and cookies cannot be refreshed silently without logging in again (the login flow uses CAPTCHA/2FA).
- Short-lived secondary tokens (`token_v2`, etc.) **are** kept fresh automatically for the active account; inactive accounts get a fresh `token_v2` from Reddit on their first load after switching.
- The panel marks sessions with `⚠` when 14 days or fewer remain and shows a toast warning on load.
- **To renew an expiring account:** click **Anonymous**, log in to that account again, and the new session is captured automatically and matched by username to update the existing profile.

## Privacy and security

- Everything stays in your browser: **no external requests, no analytics, no servers, no password storage**.
- Session cookies are encrypted at rest with AES-GCM. By default the key is stored in the same userscript manager storage, so this keeps tokens out of plain sight in the storage viewer but does not protect against someone with full access to your browser profile. Optional passphrase mode wraps the vault key with a key derived via WebCrypto **PBKDF2-HMAC-SHA-256 (600,000 iterations, random 16-byte salt)** and protects saved snapshots against offline profile/export theft; the passphrase itself is never stored. While unlocked, the unwrapped key is cached per tab in `sessionStorage` (`ras-vault-session`), so other scripts running on `reddit.com` can read it until you **Lock** or close the tab.
- A `reddit_session` cookie is a bearer token that grants full access to the corresponding Reddit account. Treat your browser profile, manager backups, and exports accordingly. Profile metadata (labels, usernames, timestamps, avatar URLs) and the live browser cookies remain unencrypted; malicious extensions or unlocked tabs are outside the threat model.
- This script swaps cookies globally in the browser profile; it does **not** isolate tabs the way Firefox Multi-Account Containers does. Avoid simultaneous write actions in multiple Reddit tabs during a switch.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Banner: `HttpOnly cookies not visible` | You are on Tampermonkey stable, or `HttpOnly` cookie access is off. Switch to **Tampermonkey BETA** (or Violentmonkey), enable the setting, disable duplicate managers, and reload. |
| Banner: `GM_cookie is not available` | Your userscript manager does not support `GM_cookie`. Use Tampermonkey BETA or Violentmonkey. |
| `Switch failed: Could not clear the active session` | Existing `HttpOnly` cookies could not be deleted. The script aborts rather than restoring into a mixed cookie jar. Fix the manager setting above and click **Retry**. |
| Logged out but an `Account N` entry appeared | Older versions saved guest tokens; v1.0.0+ requires `reddit_session` **and** a logged-in DOM, and removes invalid profiles on load. Update the script. |
| A profile shows `Expired` | Log in to that account again (via **Anonymous** → **Log In**); auto-capture renews the existing profile. |

## Links

- **Source code & issues:** https://github.com/Diegiwg/my-userscripts/tree/main/reddit
- **Full README:** https://github.com/Diegiwg/my-userscripts/blob/main/reddit/README.md
- **License:** MIT — https://github.com/Diegiwg/my-userscripts/blob/main/LICENSE
- **Direct install (raw):** https://raw.githubusercontent.com/Diegiwg/my-userscripts/main/reddit/reddit-account-switcher.user.js
