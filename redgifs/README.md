# RedGifs Plus

A single userscript for RedGifs with arrow-key post navigation and video autoplay. It works on the home feed (`/`), on both the **For You** and **Trending** tabs, and on video pages.

## Features

Both features are enabled by default and can be toggled independently in the script's control panel (the `R+` button at the bottom-right of the page). Settings are saved in `localStorage`.

### 1. Arrow-key navigation

- Intercepts `ArrowUp`/`ArrowDown` **before** the site's own handler (which scrolls the feed by one screen).
- Moves a cursor between `[data-feed-item-id]` cards of the active feed, in visual order (row by row).
- Centers the selected post with `scrollIntoView({ behavior: 'smooth', block: 'center' })`.
- Highlights the selected card with a ring in the site's accent color.
- When moving past the last loaded card, pushes the feed to the bottom to trigger the site's infinite loading and continues with the new cards. If nothing more loads, it wraps back to the first card.
- Ignores the arrow keys while typing in a field or when Ctrl/Alt/Meta/Shift is held.

### 2. Autoplay + loop

- Forces every `<video>` to `loop`, `muted`, `playsinline`, `autoplay` and calls `play()` automatically.
- A `MutationObserver` catches new videos (the site only mounts a player on the active card), and a 500 ms interval resumes any video that got paused.

## Compatibility

`@grant none` — works in Tampermonkey, Violentmonkey, Greasemonkey and equivalent managers, with no `GM_*` APIs.

## Installation

Open `redgifs-plus.user.js` in your userscript manager, or use the raw URL:

```text
https://raw.githubusercontent.com/Diegiwg/my-userscripts/main/redgifs/redgifs-plus.user.js
```

You can also import the local file from the Tampermonkey dashboard (`Utilities -> Import from file`).

## Updates

The script header has both `@updateURL` and `@downloadURL` pointing to the raw file above. The manager periodically reads `@version` from `@updateURL` and, when a newer version is published, downloads and installs the script from `@downloadURL` automatically. No manual reinstall is needed.

Notes:

- The `@version` in the header must be bumped on every change; otherwise the manager sees no update.
- Checks happen on the manager's own schedule (Tampermonkey checks roughly once a day by default; it can be forced from the dashboard). Raw GitHub content is cached for up to 5 minutes, so a just-published release may take a few minutes to appear.
- Install from the install URL (not from a local file import) so the manager associates the script with its update URLs.
- To disable automatic updates, remove `@updateURL` from your local copy or turn off updates in the manager.

## Implementation notes

- The site registers its own arrow-key handler on `window` (bubble phase) and scrolls `.previewFeed`. The script uses a capture-phase listener with `preventDefault()` + `stopImmediatePropagation()` to take precedence.
- The initial selection uses the card under the center of the viewport, the same heuristic the site uses.
- The selected card is marked with `data-rgpn-selected` instead of a CSS class: the site's React rewrites card `className` on every render, but preserves custom data attributes.
- The real scroll container is `.App.nav.desktop.scrolled` (an ancestor of `.previewFeed`); that is the element `scrollIntoView` moves.
- The **For You** tab requires login; without it the site shows "You must be logged in to view the 'For You' feed". The script works there when logged in.
- To add a new function: register it in `FEATURES`, implement the logic, and handle its id in `applyFeature()`. The control panel is generated from the registry.
