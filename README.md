# My Userscripts

Personal collection of userscripts (Tampermonkey / Violentmonkey / Greasemonkey) for sites I use. Each script lives in its own directory, following the same idea as [`my-skills`](https://github.com/Diegiwg/my-skills).

## Structure

```
<site>/
├── <name>.user.js   # main script, with @name/@match/@version metadata
└── README.md         # what it does, how to install, notes
```

## Conventions

- Script files end in `.user.js` so managers recognize them.
- Every script declares `@name`, `@version`, `@description`, `@author`, `@match` and `@grant` in its header.
- Scripts with `@updateURL`/`@downloadURL` update automatically; bump `@version` for every release.
- Prefer `@grant none` when no special privileges are needed.
- Commits use `feat:` / `fix:` / `docs:`, as in `my-skills`.
- All code, docs and comments are written in English.

## Installation

Open the raw URL of a `.user.js` and install it in Tampermonkey/Violentmonkey, or use the script's install link when available.

You can also import the local file from the Tampermonkey dashboard (`Utilities -> Import from file`).

## Scripts

- [`redgifs/redgifs-plus.user.js`](redgifs/README.md) — optional retro mode that repaints the whole RedGifs site and the script UI in 1-bit pixel black & white, plus arrow-key post navigation with infinite feed, autoplay/loop, downloads and more.
- [`reddit/reddit-account-switcher.user.js`](reddit/README.md) — save and switch between multiple Reddit accounts in one click, with an Anonymous (sign out) option and encrypted local session storage with optional passphrase protection.
- [`whatsapp/whatsapp-account-switcher.user.js`](whatsapp/README.md) — save and switch between multiple WhatsApp Web accounts in one click, with full local session and chat-cache snapshots in an encrypted vault with optional passphrase protection.
