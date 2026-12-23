# RedGifs Plus

A single userscript for RedGifs with optional **Retro mode** — an opt-in **retro 1-bit UI** (pure black & white, pixel fonts, checkerboard dithering, hard pixel shadows) that reskins the entire site and the script's own panel — plus arrow-key post navigation, video autoplay and more. It works on the home feed (`/`), on both the **For You** and **Trending** tabs, and on video pages.

## Features

All features are enabled by default and can be toggled independently in the script's control panel (the `R+` button at the bottom-right of the page). Settings are saved in `localStorage`. **Retro mode is the one opt-in exception: it is off by default**, so the site and panel keep their classic look until you enable it.

### Retro mode (optional)

- **Off by default**: with `Retro mode` unchecked, RedGifs keeps its original look and the script's UI uses the classic theme (round `R+` launcher, dark panel with yellow `#ebfa63` accent and DM Sans, yellow selection ring, native-styled sidebar buttons). Enable `Retro mode` in the panel to switch everything to 1-bit; disable it to switch back instantly.
- **Whole interface**: when enabled, the theme restyles the entire RedGifs site — top bar, left menu, search bar and search popup, tabs, feed cards (info panel, progress bar, sidebar), feed modules, niche/creator cards, filter pills, popups, auth pages, the age gate and the CookieYes consent banner — in pure black & white with pixel fonts, square corners, hard borders and checkerboard dithering.
- **Script UI too**: the launcher, control panel, toasts, help dialog, lightbox controls and the injected `FAV` / `URL` / `MP4` / `GIF` sidebar buttons all switch to the 1-bit pixel style, and the selection ring turns white/black.
- **Design tokens**: the theme overrides RedGifs' CSS custom properties at `:root` (palette, radii, typography, button states) so anything built from the design system follows automatically, plus scoped rules for components that use hardcoded values.
- **Media stays in color**: photos, avatars and videos are left untouched; only the interface chrome is monochrome. The RedGIFs logo, icons and verified badge are flattened to white.
- **Typography**: `VT323` is the base text font; `Press Start 2P` is used for menus, tabs, buttons, badges, headings, filter pills and card usernames.
- **1-bit interactions**: hover, active, focus and selected states invert to white-on-black or black-on-white; scrollbars, toggles and checkboxes are square; the card sidebar becomes a stack of pixel tiles.

### Control panel & retro UI

- **Launcher**: classic round `R+` button by default; in Retro mode it becomes a square button with a blinking LED pixel, hard white pixel shadow and an inverted, pressed state while the panel is open.
- **Panel window**: classic dark/yellow panel by default; in Retro mode it becomes a black window with a white title bar (pixel heart logo, version tag, `X` button), checkerboard dither divider, hard `6px` shadow, custom square scrollbar, `AUTO-SAVED` indicator and live counter (`24/24 ON` with Retro mode on, `23/24 ON` with it off).
- **Search**: type in the `> SEARCH FEATURES` prompt to filter feature rows and their option sections in real time. `X` clears the query, `Esc` clears it first and closes the panel on the next press; the counter switches to `N MATCH` and an empty-state box appears when nothing matches.
- **Pixel controls**: checkboxes render as `[ ]` / `[X]` tiles; hovering a feature row inverts it; inputs and selects invert on focus; buttons press down by `3px`; every option section has an inverted white title bar.
- **Overlays**: classic dark overlays by default; in Retro mode, toasts (`> MESSAGE`), the shortcuts help dialog and the lightbox controls use the same 1-bit style and the selected post gets a white/black ring instead of the site's yellow accent.
- **Sidebar buttons**: in Retro mode, the injected `FAV`, `URL`, `MP4` and `GIF` buttons are rendered as black pixel tiles with white borders, icons and labels.
- **Fonts**: `Press Start 2P` (display) and `VT323` (body), both SIL OFL 1.1, embedded as base64 WOFF2 — no external font requests and no `GM_*` APIs. Animations are disabled under `prefers-reduced-motion`.
- **Panel keys**: `Esc` closes the panel and returns focus to the launcher; the panel handles its own keyboard events so feed shortcuts do not fire while interacting with it.

### 1. Arrow-key navigation

- Intercepts `ArrowUp`/`ArrowDown` **before** the site's own handler (which scrolls the feed by one screen).
- Moves a cursor between `[data-feed-item-id]` cards of the active feed, in visual order (row by row).
- Centers the selected post with `scrollIntoView({ behavior: 'smooth', block: 'center' })`.
- Highlights the selected card with a white/black 1-bit ring (`outline` + hard outer shadow, no rounded corners).
- When moving past the last loaded card, pushes the feed to the bottom to trigger the site's infinite loading and continues with the new cards. If nothing more loads, it wraps back to the first card.
- Ignores the arrow keys while typing in a field or when Ctrl/Alt/Meta/Shift is held.

### 2. Autoplay + loop

- Forces every `<video>` to `loop`, `muted`, `playsinline`, `autoplay` and calls `play()` automatically.
- A `MutationObserver` catches new videos (the site only mounts a player on the active card), and a 500 ms interval resumes any video that got paused.

### 3. Download media

- Adds **MP4** and **GIF** buttons to the sidebar of each post that has media loaded, in the same style and position as the site's own buttons (before the "more" button): a 32×32 stroke icon and a label, reusing the site's button class.
- **MP4** downloads the direct file from `media.redgifs.com` — the original video, with its audio track.
- **GIF** generates a silent, looping GIF in the browser (RedGifs has no server-side `.gif` variant). Defaults: 10 fps, 400 px wide, up to 5 seconds — change `CONFIG.gif` to adjust.
- Button label changes to `...`, then `OK` or `ERR`, and a toast reports the result. The feature can be toggled off in the panel, which also removes the injected buttons.

### 4. Hide ads & modules

- Injects CSS that hides the `liveAdButton` (and its sidebar item) on posts, plus sponsored feed modules (`.FeedModule`, `[data-feed-item-id^="feed-module-"]`).
- Toggling it off removes the style entirely.

### 5. Extra shortcuts

- `↑`/`↓` or `K`/`J` — previous / next post (J/K require navigation enabled)
- `Enter` — open the selected post (`/watch/<id>`)
- `C` — copy the selected post link
- `M` — mute / unmute the active video
- `Space` — play / pause the active video (an explicit pause is remembered, so the autoplay sweep will not resume it)
- `F` — fullscreen the active post
- `?` — toggle a shortcut help overlay (`Esc`, the `X` button or clicking the backdrop closes it)
- Shortcuts are ignored while typing in fields, on focused buttons/links, or with Ctrl/Alt/Meta held.

### 6. Copy media URL

- Adds a **URL** button to each post's sidebar (same native style, placed before MP4/GIF) that copies the direct `media.redgifs.com/...mp4` link to the clipboard.
- Independent of the download feature; toggling it off removes the button.

### 7. Remember position

- Saves the selected post ID in `localStorage` (`rg-plus-last-post`) whenever a post is selected.
- On load, waits for the feed cards and restores the selection, scrolling it to the center. Toggling the feature off stops saving/restoring.

### 8. Tab shortcuts

- `1` switches to the **For You** tab, `2` to **Trending**; `[` and `]` cycle between them.
- Clicks the site's own tab button, so it respects login requirements and normal feed loading.

### 9. Tag / creator blocklist

- The control panel shows a textarea (one tag or creator per line, commas also work) stored in `settings.blocklist`.
- Cards whose hashtags match a blocked tag, or whose username contains a blocked creator string, get hidden via `data-rgp-blocked` and an injected CSS rule.
- Independent toggle: turning it off removes the attribute and the injected style.

### 10. Keyword filter

- Adds a second textarea in the panel (one keyword/phrase per line) stored in `settings.keywords`.
- Hides any card whose visible text contains a keyword, using `data-rgp-keyword-hidden` and its own style. Independent toggle.

### 11. Mark as viewed

- Tracks every selected/active post in `localStorage` (`rg-plus-viewed-v1`, capped at 5000 IDs).
- Viewed cards get `data-rgp-viewed` and are dimmed (`opacity: .45`), except while they are the selected or active card so the current post stays bright.
- Toggle off removes the dimming and attributes but keeps the viewed history.

### 12. Local favorites

- Adds a **FAV** button to each post sidebar; clicking toggles **SAVED** and stores the post ID in `settings.favorites` (`localStorage`), no account needed.
- The control panel shows a Favorites list with links to `/watch/<id>` and a remove button. The star button and list stay in sync.
- Toggle off removes the sidebar buttons; the list stays in settings and returns when re-enabled.

### 13. Bulk download

- Adds a panel section with a **Download all loaded (MP4)** button.
- Collects the unique direct MP4 URLs from all currently loaded cards and downloads them sequentially with a 600 ms delay between files, updating the button with progress (`Downloading 1/N...`) and a final toast with ok/failed counts.
- Stops if the feature is toggled off mid-run.

### 14. MP4 quality choice

- The panel has an MP4 quality select: **Original** (HD, with audio), **Mobile** (smaller file, with audio) or **Silent** (no audio), stored in `settings.mp4Quality`.
- Uses the CDN variants `...mp4`, `...-mobile.mp4` and `...-silent.mp4`. Applies to the MP4 download button, the copy URL button and bulk download; GIF generation always uses the original file.

### 15. GIF options

- Panel inputs for **FPS**, **width (px)** and **max seconds** (validated/clamped), saved in `settings.gif` and applied to the next GIF generated.
- Defaults remain 10 fps, 400 px, 5 seconds; lower values generate faster.

### 16. Filename template

- Panel text input stored in `settings.filenameTemplateStr`, supporting `{id}`, `{creator}` and `{date}` placeholders. Applied to MP4 and GIF downloads (including bulk download) after sanitizing illegal filename characters.
- When the feature is disabled, filenames fall back to `{id}`.

### 17. Trim / clip

- Adds **Start (s)** and **End (s)** fields in the panel (stored in `settings.trim`). End `0` uses the GIF max seconds from the start point.
- Applies to both GIF extraction paths (WebCodecs and the video/canvas fallback). Tested: start 1 s / end 2 s at 5 fps produced a 200×356 GIF of ~189 KB in ~385 ms.

### 18. Auto-advance

- When enabled, turns off looping for videos and moves to the next post when the active video fires `ended`.
- Restores looping when disabled (if autoplay is on). Works with or without the autoplay feature.

### 19. Pause inactive videos

- Only videos in the active (`.GifPreview_isActive`) or selected post are allowed to play; any other `<video>` is paused by a MutationObserver + 500 ms sweep.
- The autoplay sweep skips paused-inactive videos, so they are not resumed until they become active/selected.

### 20. Lightbox preview

- Press `L` to open the selected post in a fullscreen overlay with a native `<video controls>` player loaded from the direct MP4 URL.
- While open: `↑`/`↓` or `J`/`K` move between posts and update the lightbox media; `Esc` or `L` closes it (`×` button and backdrop click also close). Disabling the feature closes any open lightbox.

### 21. Volume memory

- Stores `{ muted, volume }` in `localStorage` (`rg-plus-volume-v1`), saved on any `volumechange` event and from the `M` mute shortcut.
- New videos receive the saved mute/volume values when patched. Defaults to muted at full volume. The lightbox player is excluded from the autoplay/volume sweeps.

### 22. Player tweaks

- Panel **Playback speed** select (0.5x–2x) applied to all videos, stored in `settings.playbackSpeed`.
- **Force HD** checkbox (`settings.hdPlayback`): when the active post video source is a `blob:` URL, swaps it once per post to the original direct `.mp4` from `media.redgifs.com` and resumes playback. Toggling the feature off resets playback rate to 1x.

### 23. Layout modes

- Panel **Layout mode** select stored in `settings.layoutMode`: **Default**, **Theater** (wider centered feed column), **Clean** (hide `.topNav`, `.ApplicationFooter`, `.fullScreenNav`, `.legalLinks`) or **Theater + clean**.
- Implemented as an injected `<style id="rgp-layout-style">`; toggling the feature off removes it.

## Compatibility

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

## Credits

- `Press Start 2P` by CodeMan38 and `VT323` by Peter Hull — both licensed under the SIL Open Font License 1.1 and embedded as latin-subset WOFF2 files.

## Implementation notes

- All script UI CSS is plain CSS in two constants: `BASE_UI_CSS` (classic dark/yellow look, used by default) and `RETRO_UI_CSS` (1-bit pixel look, with the two embedded `@font-face` rules and the `--rgp-px` / `--rgp-tt` font variables). `addPanelStyle()` / `updatePanelStyle()` write the active one into `<style id="rgp-style">`; no classes are added to site elements except the existing `data-rgp-*` attributes.
- The site theme lives in `SITE_THEME_CSS` and is applied by `applySiteTheme()` as `<style id="rgp-site-theme">` only when Retro mode is on. Selectors use the site's stable classes and design tokens, plus `[class*="_Button_"]`-style matches for hashed CSS-module names, so restyling is broad without touching site markup.
- Retro mode is the `retroMode` feature, registered with `defaultOn: false` (the only opt-in feature); `applyFeature('retroMode')` swaps the panel stylesheet, toggles the site theme and updates the selection ring via `updateHighlightStyle()`.
- The panel is a flex column (fixed title bar, scrollable `#rgp-body`, fixed footer). `applyPanelFilter()` handles both the search query and the feature on/off state for the option sections, and updates the counter and empty state in one place.
- The site registers its own arrow-key handler on `window` (bubble phase) and scrolls `.previewFeed`. The script uses a capture-phase listener with `preventDefault()` + `stopImmediatePropagation()` to take precedence.
- The initial selection uses the card under the center of the viewport, the same heuristic the site uses.
- The selected card is marked with `data-rgpn-selected` instead of a CSS class: the site's React rewrites card `className` on every render, but preserves custom data attributes.
- The real scroll container is `.App.nav.desktop.scrolled` (an ancestor of `.previewFeed`); that is the element `scrollIntoView` moves.
- The **For You** tab requires login; without it the site shows "You must be logged in to view the 'For You' feed". The script works there when logged in.
- The player uses blob URLs, so downloads derive the direct MP4 from the poster image (`...-mobile.jpg` -> `....mp4`). `media.redgifs.com` sends `Access-Control-Allow-Origin` for the RedGifs origin, so a plain `fetch()` works with `@grant none` — no `GM_*` APIs needed.
- The GIF encoder is self-contained: median-cut palette, nearest-color mapping and LZW compression, producing an animated GIF89a with an infinite-loop extension. GIF bytes are written into a single preallocated `Uint8Array` instead of growing a JS array.
- GIF frame extraction prefers **WebCodecs** (`VideoDecoder`): `mp4box.js` (loaded on demand from jsDelivr) demuxes the MP4, samples are decoded directly into `VideoFrame`s, and the raw `avcC` box body is passed as the decoder `description`. This cut GIF generation from ~4.3 s to ~1.5 s on a test post. If `VideoDecoder` or the script load fails, it falls back to seeking a `<video>` element and reading frames through canvas.
- To add a new function: register it in `FEATURES`, implement the logic, and handle its id in `applyFeature()`. The control panel is generated from the registry.
