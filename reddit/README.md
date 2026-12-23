# Reddit Account Switcher

A userscript inspired by [Reddit Multiple Accounts](https://addons.mozilla.org/en-US/firefox/addon/reddit-multiple-accounts/): save several Reddit sessions and switch between them in one click, without logging out and back in.

## Features

- **Auto-capture** — any signed-in session found on a Reddit page load is saved automatically (with username, profile picture and all cookies). No manual save button: just log in with Reddit's own **Log In** and the account appears in the panel.
- **One-click switching** — clicking a saved account swaps the Reddit cookies (including the `theme` light/dark preference cookie) and reloads the page (and other open Reddit tabs on the same origin). The outgoing session is saved automatically so you can switch back instantly. A full-screen spinner blocks all clicks and keystrokes until the page reloads (or until an error is reported).
- **Automatic cookie refresh** — the active profile's cookies are refreshed on every page load, on tab visibility, and every 5 minutes while a Reddit tab is open, so short-lived tokens stay current.
- **Anonymous** — one click to sign out (clear Reddit cookies) and reload, while keeping all saved accounts.
- **Rename / delete** — `✎` and `🗑` buttons on each saved account.
- **Encrypted local storage** — session cookies are encrypted with AES-GCM before being written to the userscript manager's storage, so tokens are not visible as plain text in the manager's storage viewer.

Open the panel with the **RS** button at the bottom-right, `Alt+A`, or the script's menu command in your userscript manager.

The panel is a fixed-height modal (460 px) with a scrollable account list. It follows Reddit's dark/light theme via CSS variables (`html.theme-light`), shows each account's profile picture when available (also on the launcher), and displays a green/red validity indicator (`Valid · Nd left` / `Expired`) instead of a cookie count. While it is open, a backdrop plus `inert` blocks all mouse and keyboard input to Reddit, and focus is trapped inside the panel:

- `↑`/`↓` or `J`/`K` — move between account rows and Anonymous
- `Enter` / `Space` — switch to the focused account (or sign out on Anonymous)
- `R` — rename the focused account, `Delete` / `Backspace` — delete it
- `Tab` / `Shift+Tab` — cycle controls; `Esc`, `×`, or the backdrop — close and restore focus

## Requirements

`GM_cookie` is required because Reddit's session cookies (`reddit_session`, `token_v2`, `token`, `d2_token`) are `HttpOnly` and cannot be read or written with `document.cookie`.

- **Tampermonkey BETA** (Chrome/Edge/Firefox) — **required** for `HttpOnly` cookies via `GM_cookie`. Tampermonkey's documentation and changelog state that `HttpOnly` access is Beta-only; stable versions do not return `reddit_session`/`token_v2` even with `Config Mode: Advanced` → `Security` → `Allow scripts to access cookies: All`. Enable that setting in Beta as well.
  - Chrome/Edge Beta extension ID: `gcalenpjmijncebpfijmoaglllgpjagf` ([Chrome Web Store](https://chromewebstore.google.com/detail/gcalenpjmijncebpfijmoaglllgpjagf)).
- **Violentmonkey** — v2.35.1+; supports `HttpOnly` cookies in stable, but you must enable "Allow HTTP-only cookies" globally **and** for this script in its settings.

Greasemonkey and Safari userscript managers do not support `GM_cookie`, so this script will not work there.

If cookie access is missing or blocked, a banner appears at the top of the page with the detected manager (`GM_info.scriptHandler` / version), the number of visible cookies, and manager-specific fix instructions, plus **Retry** and **Dismiss** buttons. Userscript headers have no standard `@requires` for manager edition, so the script checks the actual capability (`GM_cookie` returning `reddit_session`/`token_v2`) instead of guessing stable vs Beta from a version string.

## Installation

Open `reddit-account-switcher.user.js` in your userscript manager, or use the raw URL:

```text
https://raw.githubusercontent.com/Diegiwg/my-userscripts/main/reddit/reddit-account-switcher.user.js
```

You can also import the local file from the Tampermonkey dashboard (`Utilities -> Import from file`) or Violentmonkey dashboard.

## Updates

The script header has `@updateURL` and `@downloadURL` pointing to the raw file above; bump `@version` on every change and install from the URL so automatic updates work.

## Implementation notes

- Unlike the reference extension (which swaps only `reddit_session`), this script snapshots and restores **all Reddit cookies** across `reddit.com` and its subdomains (`www`, `old`, `new`, `sh`, `np`, `mod`, `ads`, `oauth`, `gateway`), deduplicated by `name|domain|path`. This avoids the mixed-session problems that happen when secondary auth tokens are left behind.
- Before switching, the script deletes the current cookies and verifies that no auth cookies remain; if they cannot be deleted, it aborts with a message instead of applying a partial session.
- Storage uses `GM_getValue`/`GM_setValue` (the manager's own key-value DB) with a per-browser AES-GCM key generated on first run and stored under `ras-vault-key`. The decrypted cookie list is cached in memory for the current page load only. The encryption keeps tokens out of plain sight in backups and the manager's storage viewer, but the key lives in the same local storage — anyone with full access to your browser profile can still use the sessions.
- The username is detected from the DOM (`shreddit-app[logged-in-username]`, `after-login-toast-dispatcher[username]`, embedded `__r` state, header links), falling back to `/user/me/`.
- `BroadcastChannel` propagates switches to other open Reddit tabs on the same origin.
- Sessions are tied to cookies only: changing your Reddit password, revoking sessions, or logging out on another device will invalidate a saved profile. Log in again to refresh it (auto-capture updates the existing profile by username).
- Reddit's visual theme preference is stored in the `theme` cookie (`1` = light, `2` = dark); because every `.reddit.com` cookie is snapshotted, the choice travels with each account when switching.
- A logged-in session requires `reddit_session` or `token_v2` — Reddit also sets `token`/`d2_token` on logged-out pages as guest tokens, so those alone are never captured as an account (and invalid snapshots are dropped on load).

## Session lifetime and renewal

- `reddit_session` is a signed cookie valid for roughly **180 days (181 days)** from login. Reddit does **not** extend it on normal browsing, so every saved profile eventually expires — there is no way to renew it silently without logging in again (Reddit's login form uses bot/CAPTCHA checks).
- `token_v2` (the short-lived ~24 h OAuth token) and other secondary cookies **are** refreshed automatically for the active profile on page load, on tab visibility, and on a 5-minute timer (`syncActiveCookies`), so the snapshot never goes stale while the account is in use. Inactive profiles get a fresh `token_v2` from Reddit on their first load after switching.
- **No silent renewal of `reddit_session` is possible**: its expiry timestamp is signed by Reddit and is not extended by browsing or by refreshing cookies. Refreshing cookies prevents stale secondary tokens, not the ~180-day countdown. The panel shows `Expires in Nd` (with `⚠` under 14 days) or `Session expired ⚠`, and warns via toast when the active session is near expiry.
- To renew an expiring account: click **Anonymous**, then log in to that account on `/login/`. The new session is captured automatically on page load and, because re-login issues a new `reddit_session`, matching by username updates the existing profile instead of creating a duplicate.
