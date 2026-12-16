// ==UserScript==
// @name         RedGifs Plus
// @namespace    https://github.com/Diegiwg/my-userscripts
// @version      0.25.0
// @description  RedGifs with a control panel: arrow-key post navigation, autoplay/loop, and more features the user can toggle.
// @author       Diegiwg
// @match        https://www.redgifs.com/*
// @match        https://redgifs.com/*
// @icon         https://www.redgifs.com/favicon-32x32.png
// @license      MIT
// @updateURL    https://raw.githubusercontent.com/Diegiwg/my-userscripts/main/redgifs/redgifs-plus.user.js
// @downloadURL  https://raw.githubusercontent.com/Diegiwg/my-userscripts/main/redgifs/redgifs-plus.user.js
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(() => {
  'use strict';

  const CONFIG = {
    feedSelector: '.previewFeed',
    cardSelector: '[data-feed-item-id]',
    selectedAttr: 'data-rgpn-selected',
    loadTimeoutMs: 4000,
    wrapWhenNoMore: true,
    autoplayIntervalMs: 500,
    downloadSweepMs: 1000,
    bulkDelayMs: 600,
    gif: { fps: 10, maxWidth: 400, maxSeconds: 5 },
    storageKey: 'rg-plus-settings-v1',
    lastPostKey: 'rg-plus-last-post',
    viewedKey: 'rg-plus-viewed-v1',
    volumeKey: 'rg-plus-volume-v1',
  };

  // Feature registry. To add a new feature: register it here, implement the
  // logic, and handle its id in applyFeature(). The panel is generated from
  // this list automatically.
  const FEATURES = [
    { id: 'navigation', name: 'Arrow-key navigation', desc: 'Up/Down move between posts and center the selected one' },
    { id: 'autoplay', name: 'Autoplay + loop', desc: 'Videos start by themselves and loop, without clicking' },
    { id: 'download', name: 'Download media', desc: 'MP4 (with audio) or GIF (no audio) buttons on posts' },
    { id: 'hideAds', name: 'Hide ads & modules', desc: 'Removes the live ad button and sponsored feed modules' },
    { id: 'shortcuts', name: 'Extra shortcuts', desc: 'J/K posts, Enter open, C copy link, M mute, Space play/pause, F fullscreen, ? help' },
    { id: 'copyUrl', name: 'Copy media URL', desc: 'Adds a URL button to copy the direct MP4 link' },
    { id: 'rememberPosition', name: 'Remember position', desc: 'Restores the last selected post after a reload' },
    { id: 'tabShortcuts', name: 'Tab shortcuts', desc: 'Press 1/2 or [ ] to switch between For You and Trending' },
    { id: 'tagBlocklist', name: 'Tag / creator blocklist', desc: 'Hide posts matching tags or creators in your list' },
    { id: 'keywordFilter', name: 'Keyword filter', desc: 'Hide posts whose description/text contains any keyword' },
    { id: 'markViewed', name: 'Mark as viewed', desc: 'Dims posts you have already opened/selected' },
    { id: 'localFavorites', name: 'Local favorites', desc: 'Star posts and keep a local saved list in the panel' },
    { id: 'bulkDownload', name: 'Bulk download', desc: 'Panel button to download all loaded posts as MP4' },
    { id: 'qualityChoice', name: 'MP4 quality choice', desc: 'Choose original, mobile or silent MP4 for downloads' },
    { id: 'gifOptions', name: 'GIF options', desc: 'Configure GIF fps, width and duration' },
    { id: 'filenameTemplate', name: 'Filename template', desc: 'Customize download names with {id}, {creator}, {date}' },
    { id: 'trimClip', name: 'Trim / clip', desc: 'Set a start and end time range for the GIF' },
    { id: 'autoAdvance', name: 'Auto-advance', desc: 'Move to the next post when the video ends (loop off)' },
    { id: 'pauseInactive', name: 'Pause inactive videos', desc: 'Only play the active/selected post; pause the rest' },
    { id: 'lightbox', name: 'Lightbox preview', desc: 'Open the selected post in a fullscreen player (L)' },
    { id: 'volumeMemory', name: 'Volume memory', desc: 'Remember mute/volume across posts and reloads' },
    { id: 'playerTweaks', name: 'Player tweaks', desc: 'Force HD direct playback and control playback speed' },
    { id: 'layoutModes', name: 'Layout modes', desc: 'Default, theater (wide column), clean (hide nav/footer) or both' },
  ];

  function loadSettings() {
    const defaults = {
      ...Object.fromEntries(FEATURES.map(f => [f.id, true])),
      blocklist: [],
      keywords: [],
      favorites: [],
      mp4Quality: 'original',
      gif: { fps: 10, maxWidth: 400, maxSeconds: 5 },
      filenameTemplateStr: '{id}',
      trim: { start: 0, end: 0 },
      playbackSpeed: 1,
      hdPlayback: true,
      layoutMode: 'default',
    };
    try {
      const raw = localStorage.getItem(CONFIG.storageKey);
      return raw ? { ...defaults, ...JSON.parse(raw) } : defaults;
    } catch (_) {
      return defaults;
    }
  }

  const settings = loadSettings();

  function saveSettings() {
    try {
      localStorage.setItem(CONFIG.storageKey, JSON.stringify(settings));
    } catch (_) { /* localStorage unavailable */ }
  }

  // ------------------------------------------------------------------
  // Styles
  // ------------------------------------------------------------------
  function addHighlightStyle() {
    const style = document.createElement('style');
    style.id = 'rgpn-style';
    style.textContent = `
      [${CONFIG.selectedAttr}] {
        outline: 3px solid #ebfa63 !important;
        outline-offset: -3px;
        box-shadow: 0 0 0 1px #161617, 0 0 18px rgba(235, 250, 99, .45) !important;
        border-radius: 8px;
      }
    `;
    document.head.appendChild(style);
  }

  function addPanelStyle() {
    const style = document.createElement('style');
    style.id = 'rgp-style';
    style.textContent = `
      #rgp-launch {
        position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;
        width: 44px; height: 44px; border-radius: 50%;
        border: 1px solid #ebfa63; background: #161617; color: #ebfa63;
        font: 700 13px 'DM Sans', sans-serif; cursor: pointer;
        box-shadow: 0 4px 18px rgba(0,0,0,.6);
      }
      #rgp-launch:hover { background: #ebfa63; color: #161617; }
      #rgp-panel {
        position: fixed; right: 16px; bottom: 70px; z-index: 2147483647;
        width: 300px; max-width: calc(100vw - 32px);
        max-height: calc(100vh - 96px); overflow-y: auto;
        background: #1b1b1d; color: #eee;
        border: 1px solid #333; border-radius: 12px;
        box-shadow: 0 12px 40px rgba(0,0,0,.7);
        font: 13px 'DM Sans', sans-serif;
        padding: 14px;
      }
      #rgp-panel[hidden] { display: none; }
      .rgp-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 2px; }
      .rgp-title { font-size: 15px; font-weight: 700; color: #ebfa63; }
      .rgp-close { background: none; border: 0; color: #aaa; font-size: 20px; cursor: pointer; line-height: 1; }
      .rgp-note { color: #999; font-size: 11px; margin-bottom: 12px; }
      .rgp-row {
        display: flex; gap: 10px; align-items: flex-start;
        padding: 10px 0; border-top: 1px solid #2b2b2e; cursor: pointer;
      }
      .rgp-row input { margin: 2px 0 0; accent-color: #ebfa63; width: 16px; height: 16px; }
      .rgp-name { font-weight: 600; }
      .rgp-desc { color: #999; font-size: 11px; margin-top: 2px; }
      .rgp-footer { margin-top: 12px; text-align: right; }
      .rgp-reset { background: none; border: 1px solid #444; color: #bbb; border-radius: 6px; padding: 4px 10px; cursor: pointer; font-size: 11px; }
      .rgp-reset:hover { border-color: #ebfa63; color: #ebfa63; }
      .rgp-dl-btn.busy { opacity: .55; cursor: progress; }
      .rgp-toast {
        position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%);
        z-index: 2147483647; background: #161617; color: #eee;
        border: 1px solid #ebfa63; border-radius: 8px; padding: 8px 14px;
        font: 12px 'DM Sans', sans-serif; pointer-events: none;
        box-shadow: 0 6px 24px rgba(0,0,0,.6);
      }
      #rgp-help {
        position: fixed; inset: 0; z-index: 2147483647;
        display: flex; align-items: center; justify-content: center;
        background: rgba(0,0,0,.6);
      }
      #rgp-help[hidden] { display: none; }
      .rgp-help-box {
        min-width: 300px; max-width: calc(100vw - 32px);
        background: #1b1b1d; color: #eee; border: 1px solid #333;
        border-radius: 12px; padding: 16px 18px; box-shadow: 0 12px 40px rgba(0,0,0,.7);
        font: 13px 'DM Sans', sans-serif;
      }
      .rgp-help-title { color: #ebfa63; font-weight: 700; font-size: 15px; margin-bottom: 10px; }
      .rgp-help-row { display: flex; gap: 12px; padding: 5px 0; border-top: 1px solid #2b2b2e; }
      .rgp-help-key { min-width: 110px; color: #ebfa63; font-family: monospace; font-size: 12px; }
      .rgp-help-desc { color: #ddd; }
      .rgp-extra { border-top: 1px solid #2b2b2e; margin-top: 8px; padding-top: 10px; }
      .rgp-extra[hidden] { display: none; }
      .rgp-extra-title { font-weight: 600; margin-bottom: 6px; }
      .rgp-extra-note { color: #999; font-size: 11px; margin-top: 4px; }
      .rgp-extra textarea, .rgp-extra input[type="text"], .rgp-extra input[type="number"], .rgp-extra select {
        width: 100%; background: #111; color: #eee; border: 1px solid #333;
        border-radius: 6px; padding: 6px 8px; font: 12px 'DM Sans', sans-serif;
      }
      .rgp-extra textarea { min-height: 64px; resize: vertical; }
      .rgp-extra-field { display: flex; align-items: center; gap: 8px; margin: 6px 0; }
      .rgp-extra-field label { min-width: 110px; color: #bbb; font-size: 11px; }
      .rgp-extra-field input { flex: 1; }
      .rgp-extra-btn {
        background: none; border: 1px solid #ebfa63; color: #ebfa63;
        border-radius: 6px; padding: 5px 10px; cursor: pointer;
        font: 600 11px 'DM Sans', sans-serif; margin-top: 6px;
      }
      .rgp-extra-btn:hover { background: #ebfa63; color: #161617; }
      .rgp-fav-row {
        display: flex; align-items: center; justify-content: space-between;
        gap: 8px; padding: 4px 0; border-top: 1px solid #2b2b2e;
      }
      .rgp-fav-row a {
        color: #ebfa63; font-size: 11px; text-decoration: none;
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      .rgp-fav-remove { background: none; border: 0; color: #aaa; cursor: pointer; font-size: 14px; line-height: 1; }
      .rgp-fav-remove:hover { color: #ebfa63; }
      #rgp-favorites-list { max-height: 140px; overflow-y: auto; }
      #rgp-lightbox {
        position: fixed; inset: 0; z-index: 2147483647;
        display: flex; align-items: center; justify-content: center;
        background: rgba(0,0,0,.92);
      }
      #rgp-lightbox[hidden] { display: none; }
      .rgp-lb-box { position: relative; display: flex; flex-direction: column; align-items: center; gap: 8px; max-width: 92vw; max-height: 94vh; }
      #rgp-lb-video { max-width: 92vw; max-height: 84vh; background: #000; border-radius: 8px; }
      .rgp-lb-caption { color: #ccc; font: 12px 'DM Sans', sans-serif; }
      .rgp-lb-close {
        position: fixed; top: 16px; right: 20px; width: 36px; height: 36px;
        background: #161617; color: #ebfa63; border: 1px solid #ebfa63;
        border-radius: 50%; font-size: 22px; line-height: 1; cursor: pointer;
      }
      .rgp-lb-close:hover { background: #ebfa63; color: #161617; }
    `;
    document.head.appendChild(style);
  }

  // ------------------------------------------------------------------
  // Arrow-key post navigation
  // ------------------------------------------------------------------
  const navState = { selectedId: null, loading: false };
  let highlightReady = false;

  function ensureHighlightStyle() {
    if (highlightReady) return;
    highlightReady = true;
    addHighlightStyle();
  }

  function isVisible(el) {
    try {
      if (typeof el.checkVisibility === 'function' && !el.checkVisibility()) return false;
    } catch (_) { /* browser without checkVisibility */ }
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
  }

  function isEditable(el) {
    return el instanceof Element &&
      !!el.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
  }

  function isInteractive(el) {
    return el instanceof Element &&
      !!el.closest('button, a, input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="button"]');
  }

  function ancestors(el) {
    const out = [];
    let p = el.parentElement;
    while (p && p !== document.body) {
      out.push(p);
      p = p.parentElement;
    }
    return out;
  }

  function activeFeed() {
    const feeds = [...document.querySelectorAll(CONFIG.feedSelector)].filter(isVisible);
    if (!feeds.length) return null;
    if (feeds.length === 1) return feeds[0];
    const el = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    return (el && feeds.find(f => f.contains(el))) || feeds[0];
  }

  function sortedCards() {
    const feed = activeFeed();
    if (!feed) return [];
    return [...feed.querySelectorAll(CONFIG.cardSelector)]
      .filter(c => {
        if (!isVisible(c)) return false;
        const r = c.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })
      .sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        const tolerance = Math.min(ra.height, rb.height) / 2;
        if (Math.abs(ra.top - rb.top) <= tolerance) return ra.left - rb.left;
        return ra.top - rb.top;
      });
  }

  function centeredCard(cards) {
    const cx = innerWidth / 2;
    const cy = innerHeight / 2;
    let best = null;
    let bestDistance = Infinity;
    for (const c of cards) {
      const r = c.getBoundingClientRect();
      if (r.bottom <= 0 || r.top >= innerHeight) continue;
      const dx = r.left + r.width / 2 - cx;
      const dy = r.top + r.height / 2 - cy;
      const distance = dx * dx + dy * dy;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = c;
      }
    }
    return best;
  }

  // The site's React rewrites card className on every render. A custom data
  // attribute survives re-renders, so it is the source of truth here.
  function clearHighlight() {
    for (const el of document.querySelectorAll(`[${CONFIG.selectedAttr}]`)) {
      el.removeAttribute(CONFIG.selectedAttr);
    }
  }

  function select(card) {
    if (!card || !card.isConnected) return;
    clearHighlight();
    card.setAttribute(CONFIG.selectedAttr, '');
    navState.selectedId = card.dataset.feedItemId || null;
    if (settings.rememberPosition && navState.selectedId) {
      try { localStorage.setItem(CONFIG.lastPostKey, navState.selectedId); } catch (_) {}
    }
    if (settings.markViewed) markViewedCard(card);
    try {
      card.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    } catch (_) {
      card.scrollIntoView({ block: 'center' });
    }
  }

  function restoreLastPosition() {
    if (!settings.rememberPosition) return;
    let id = null;
    try { id = localStorage.getItem(CONFIG.lastPostKey); } catch (_) { return; }
    if (!id) return;
    let tries = 0;
    const timer = window.setInterval(() => {
      if (!settings.rememberPosition) {
        window.clearInterval(timer);
        return;
      }
      const card = [...document.querySelectorAll(CONFIG.cardSelector)]
        .find(c => c.dataset.feedItemId === id);
      if (card) {
        window.clearInterval(timer);
        select(card);
      } else if (++tries > 20) {
        window.clearInterval(timer);
      }
    }, 500);
  }

  function scrollableOf(feed) {
    const candidates = [feed, ...ancestors(feed)];
    for (const el of candidates) {
      if (!el || !(el instanceof HTMLElement)) continue;
      const cs = getComputedStyle(el);
      if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 1) return el;
    }
    return document.scrollingElement || document.documentElement;
  }

  // Past the last loaded card, push the feed to the bottom to trigger the
  // site's infinite loading, then continue with the newly added cards.
  function loadMore(cardsBefore) {
    const feed = activeFeed();
    if (!feed) return Promise.resolve(null);
    const sc = scrollableOf(feed);
    const known = new Set(cardsBefore.map(c => c.dataset.feedItemId));
    try {
      sc.scrollTop = sc.scrollHeight;
    } catch (_) {
      sc.scrollTo(0, sc.scrollHeight);
    }
    return new Promise(resolve => {
      const startedAt = Date.now();
      const check = () => {
        const fresh = sortedCards().filter(c => !known.has(c.dataset.feedItemId));
        if (fresh.length) {
          resolve(fresh[0]);
          return;
        }
        if (Date.now() - startedAt > CONFIG.loadTimeoutMs) {
          resolve(null);
          return;
        }
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    });
  }

  function move(direction) {
    if (navState.loading) return;
    ensureHighlightStyle();
    const cards = sortedCards();
    if (!cards.length) return;

    let index = navState.selectedId
      ? cards.findIndex(c => c.dataset.feedItemId === navState.selectedId)
      : -1;

    if (index === -1) {
      // First keypress (or tab switch): start from the card at the center.
      const seed = centeredCard(cards);
      index = seed ? cards.indexOf(seed) : (direction > 0 ? -1 : 0);
    }

    const next = index + direction;
    if (next >= cards.length) {
      navState.loading = true;
      loadMore(cards).then(fresh => {
        navState.loading = false;
        if (fresh && fresh.isConnected) {
          select(fresh);
        } else if (CONFIG.wrapWhenNoMore) {
          select(cards[0]);
        }
      });
      return;
    }
    select(cards[next < 0 ? 0 : next]);
  }

  // ------------------------------------------------------------------
  // Extra shortcuts
  // ------------------------------------------------------------------
  function activeVideo() {
    const card = navState.selectedId
      ? [...document.querySelectorAll(CONFIG.cardSelector)]
          .find(c => c.dataset.feedItemId === navState.selectedId)
      : null;
    const active = document.querySelector('.GifPreview_isActive');
    for (const el of [card, active]) {
      if (!el) continue;
      const video = el.querySelector('video');
      if (video) return video;
    }
    return document.querySelector('video');
  }

  function selectedPostId() {
    return navState.selectedId ||
      document.querySelector('.GifPreview_isActive')?.dataset.feedItemId ||
      document.querySelector('[data-rgpn-selected]')?.dataset.feedItemId ||
      null;
  }

  function openSelected() {
    const id = selectedPostId();
    if (!id) {
      toast('No post selected');
      return;
    }
    location.href = `${location.origin}/watch/${id}`;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        return ok;
      } catch (_) {
        return false;
      }
    }
  }

  async function copySelectedLink() {
    const id = selectedPostId();
    if (!id) {
      toast('No post selected');
      return;
    }
    const url = `${location.origin}/watch/${id}`;
    toast((await copyText(url)) ? 'Link copied' : 'Could not copy link');
  }

  function toggleMute() {
    const video = activeVideo();
    if (!video) {
      toast('No video found');
      return;
    }
    video.muted = !video.muted;
    if (!video.muted) video.volume = 1;
    rememberVideoVolume(video);
    toast(video.muted ? 'Muted' : 'Unmuted');
  }

  function togglePlay() {
    const video = activeVideo();
    if (!video) {
      toast('No video found');
      return;
    }
    if (video.paused) {
      if (video.dataset) video.dataset.rgpUserPaused = '0';
      video.play().catch(() => {});
    } else {
      // Mark it so the autoplay sweep does not immediately resume it.
      if (video.dataset) video.dataset.rgpUserPaused = '1';
      video.pause();
    }
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
      return;
    }
    const video = activeVideo();
    const target = (video && (video.closest('.GifPreview') || video.closest('.Player') || video)) ||
      document.querySelector('.GifPreview_isActive') ||
      document.querySelector('[data-rgpn-selected]') ||
      document.documentElement;
    if (target && typeof target.requestFullscreen === 'function') {
      target.requestFullscreen().catch(() => {});
    }
  }

  function switchTab(mode) {
    const tabs = [...document.querySelectorAll('button[role="tab"], button')]
      .filter(button => /^(For You|Trending)$/i.test((button.innerText || '').trim()));
    if (!tabs.length) {
      toast('Tabs not found');
      return;
    }
    let target;
    if (mode === 'forYou') target = tabs.findIndex(t => /for you/i.test(t.innerText));
    else if (mode === 'trending') target = tabs.findIndex(t => /trending/i.test(t.innerText));
    else {
      const current = tabs.findIndex(t => t.getAttribute('aria-selected') === 'true');
      target = ((current < 0 ? 0 : current) + mode + tabs.length) % tabs.length;
    }
    if (target < 0) target = 0;
    const tab = tabs[target];
    if (tab && tab.getAttribute('aria-selected') !== 'true') {
      tab.click();
      toast(`Switched to ${tab.innerText.trim()}`);
    }
  }

  const HELP_ROWS = [
    ['Up / Down or K / J', 'Previous / next post'],
    ['1 / 2 or [ / ]', 'Switch For You / Trending tab'],
    ['Enter', 'Open selected post'],
    ['C', 'Copy selected post link'],
    ['M', 'Mute / unmute active video'],
    ['Space', 'Play / pause active video'],
    ['F', 'Fullscreen active post'],
    ['L', 'Open / close lightbox preview'],
    ['?', 'Toggle this help'],
    ['Esc', 'Close this help'],
  ];

  function ensureHelpOverlay() {
    if (document.getElementById('rgp-help')) return;
    const overlay = document.createElement('div');
    overlay.id = 'rgp-help';
    overlay.hidden = true;
    const box = document.createElement('div');
    box.className = 'rgp-help-box';
    const title = document.createElement('div');
    title.className = 'rgp-help-title';
    title.textContent = 'RedGifs Plus - shortcuts';
    box.appendChild(title);
    for (const [keys, desc] of HELP_ROWS) {
      const row = document.createElement('div');
      row.className = 'rgp-help-row';
      const key = document.createElement('span');
      key.className = 'rgp-help-key';
      key.textContent = keys;
      const text = document.createElement('span');
      text.className = 'rgp-help-desc';
      text.textContent = desc;
      row.append(key, text);
      box.appendChild(row);
    }
    overlay.appendChild(box);
    overlay.addEventListener('click', () => {
      overlay.hidden = true;
    });
    document.body.appendChild(overlay);
  }

  function toggleHelp(force) {
    ensureHelpOverlay();
    const overlay = document.getElementById('rgp-help');
    overlay.hidden = force === undefined ? !overlay.hidden : !force;
  }

  // The site registers its own Up/Down handler on window (bubble phase) and
  // scrolls the feed. We capture first and stop that handler from running.
  window.addEventListener('keydown', event => {
    if (isEditable(event.target)) return;
    const lightbox = document.getElementById('rgp-lightbox');
    const lightboxOpen = lightbox && !lightbox.hidden;
    if (lightboxOpen) {
      const lower = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeLightbox();
        return;
      }
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      if (settings.navigation && !event.shiftKey &&
        (event.key === 'ArrowDown' || event.key === 'ArrowUp' || lower === 'j' || lower === 'k')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        move((event.key === 'ArrowDown' || lower === 'j') ? 1 : -1);
        window.setTimeout(updateLightbox, 120);
        return;
      }
      if (lower === 'l') {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeLightbox();
        return;
      }
      return;
    }
    const help = document.getElementById('rgp-help');
    const helpOpen = help && !help.hidden;
    if (event.key === 'Escape' && helpOpen) {
      event.preventDefault();
      help.hidden = true;
      return;
    }
    if (helpOpen) return;

    if (settings.navigation && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      move(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }

    if (!settings.shortcuts && !settings.tabShortcuts) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (isInteractive(event.target)) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;

    if (settings.shortcuts && key === '?') {
      event.preventDefault();
      event.stopImmediatePropagation();
      toggleHelp();
      return;
    }
    if (event.shiftKey) return;

    if (settings.tabShortcuts && (key === '1' || key === '2' || key === '[' || key === ']')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (key === '1') switchTab('forYou');
      else if (key === '2') switchTab('trending');
      else switchTab(key === '[' ? -1 : 1);
      return;
    }
    if (!settings.shortcuts) return;

    if ((key === 'j' || key === 'k') && settings.navigation) {
      event.preventDefault();
      event.stopImmediatePropagation();
      move(key === 'j' ? 1 : -1);
    } else if (key === 'Enter') {
      event.preventDefault();
      event.stopImmediatePropagation();
      openSelected();
    } else if (key === 'c') {
      event.preventDefault();
      event.stopImmediatePropagation();
      copySelectedLink();
    } else if (key === 'm') {
      event.preventDefault();
      event.stopImmediatePropagation();
      toggleMute();
    } else if (key === ' ') {
      event.preventDefault();
      event.stopImmediatePropagation();
      togglePlay();
    } else if (key === 'f') {
      event.preventDefault();
      event.stopImmediatePropagation();
      toggleFullscreen();
    } else if (key === 'l' && settings.lightbox) {
      event.preventDefault();
      event.stopImmediatePropagation();
      openLightbox();
    }
  }, { capture: true });

  // ------------------------------------------------------------------
  // Autoplay + loop
  // ------------------------------------------------------------------
  let autoplayTimer = null;
  let autoplayObserver = null;

  function patchVideo(video) {
    if (video.dataset && video.dataset.rgAutoplay === '1') return;
    if (video.dataset) video.dataset.rgAutoplay = '1';

    const loop = !settings.autoAdvance;
    video.loop = loop;
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.autoplay = true;
    if (loop) video.setAttribute('loop', '');
    else video.removeAttribute('loop');
    video.setAttribute('muted', '');
    video.setAttribute('playsinline', '');
    video.setAttribute('autoplay', '');
    applyVolumePreference(video);
  }

  let volumeState = null;

  function getVolumeState() {
    if (!volumeState) {
      try {
        const raw = localStorage.getItem(CONFIG.volumeKey);
        const parsed = raw ? JSON.parse(raw) : null;
        volumeState = parsed && typeof parsed.muted === 'boolean'
          ? { muted: parsed.muted, volume: Math.min(1, Math.max(0, Number(parsed.volume) || 1)) }
          : { muted: true, volume: 1 };
      } catch (_) {
        volumeState = { muted: true, volume: 1 };
      }
    }
    return volumeState;
  }

  function saveVolumeState() {
    try {
      localStorage.setItem(CONFIG.volumeKey, JSON.stringify(getVolumeState()));
    } catch (_) { /* storage unavailable */ }
  }

  function rememberVideoVolume(video) {
    if (!settings.volumeMemory || !video) return;
    const state = getVolumeState();
    state.muted = !!video.muted;
    state.volume = Math.min(1, Math.max(0, Number(video.volume)));
    saveVolumeState();
  }

  function applyVolumePreference(video) {
    if (!settings.volumeMemory || !video) return;
    const state = getVolumeState();
    video.muted = state.muted;
    video.volume = state.volume;
  }

  document.addEventListener('volumechange', event => {
    if (event.target instanceof HTMLVideoElement && settings.volumeMemory) {
      rememberVideoVolume(event.target);
    }
  }, true);

  function tryPlay(video) {
    // RedGifs' player can have a 0x0 rect (CSS) even while active, so viewport
    // visibility is not a valid criterion here - only the paused state is.
    if (!video.isConnected || !video.paused || video.ended) return;
    if (video.dataset && video.dataset.rgpUserPaused === '1') return;
    try {
      const result = video.play();
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch (_) { /* autoplay blocked for now; the next sweep will retry */ }
  }

  function isPlaybackVideo(video) {
    const card = video.closest(CONFIG.cardSelector);
    if (!card) return true;
    if (card.classList.contains('GifPreview_isActive')) return true;
    if (card.hasAttribute(CONFIG.selectedAttr)) return true;
    if (navState.selectedId && card.dataset.feedItemId === navState.selectedId) return true;
    return false;
  }

  function sweepVideos() {
    for (const video of document.querySelectorAll('video')) {
      if (video.id === 'rgp-lb-video') continue;
      patchVideo(video);
      if (settings.pauseInactive && !isPlaybackVideo(video)) {
        if (!video.paused) {
          try { video.pause(); } catch (_) {}
        }
        continue;
      }
      tryPlay(video);
    }
  }

  let pauseTimer = null;
  let pauseObserver = null;

  function sweepPauseInactive() {
    if (!settings.pauseInactive) return;
    for (const video of document.querySelectorAll('video')) {
      if (video.id === 'rgp-lb-video') continue;
      if (!isPlaybackVideo(video) && !video.paused) {
        try { video.pause(); } catch (_) {}
      }
    }
  }

  function startPauseInactive() {
    if (pauseTimer) return;
    pauseObserver = new MutationObserver(() => sweepPauseInactive());
    pauseObserver.observe(document.documentElement, { childList: true, subtree: true });
    pauseTimer = window.setInterval(sweepPauseInactive, CONFIG.autoplayIntervalMs);
    sweepPauseInactive();
  }

  function stopPauseInactive() {
    if (pauseTimer) {
      window.clearInterval(pauseTimer);
      pauseTimer = null;
    }
    if (pauseObserver) {
      pauseObserver.disconnect();
      pauseObserver = null;
    }
  }

  function startAutoplay() {
    if (autoplayTimer) return;
    autoplayObserver = new MutationObserver(() => sweepVideos());
    autoplayObserver.observe(document.documentElement, { childList: true, subtree: true });
    autoplayTimer = window.setInterval(sweepVideos, CONFIG.autoplayIntervalMs);
    sweepVideos();
  }

  function stopAutoplay() {
    if (autoplayTimer) {
      window.clearInterval(autoplayTimer);
      autoplayTimer = null;
    }
    if (autoplayObserver) {
      autoplayObserver.disconnect();
      autoplayObserver = null;
    }
  }

  let autoAdvTimer = null;
  let autoAdvObserver = null;

  function onVideoEnded() {
    if (!settings.autoAdvance || navState.loading) return;
    move(1);
  }

  function sweepAutoAdvance() {
    if (!settings.autoAdvance) return;
    for (const video of document.querySelectorAll('video')) {
      if (video.id === 'rgp-lb-video') continue;
      if (video.dataset.rgpAdvance !== '1') {
        video.dataset.rgpAdvance = '1';
        video.addEventListener('ended', onVideoEnded);
      }
      if (video.loop) {
        video.loop = false;
        video.removeAttribute('loop');
      }
    }
  }

  function startAutoAdvance() {
    if (autoAdvTimer) return;
    autoAdvObserver = new MutationObserver(() => sweepAutoAdvance());
    autoAdvObserver.observe(document.documentElement, { childList: true, subtree: true });
    autoAdvTimer = window.setInterval(sweepAutoAdvance, CONFIG.autoplayIntervalMs);
    sweepAutoAdvance();
  }

  function stopAutoAdvance() {
    if (autoAdvTimer) {
      window.clearInterval(autoAdvTimer);
      autoAdvTimer = null;
    }
    if (autoAdvObserver) {
      autoAdvObserver.disconnect();
      autoAdvObserver = null;
    }
    for (const video of document.querySelectorAll('video')) {
      if (settings.autoplay) {
        video.loop = true;
        video.setAttribute('loop', '');
      }
    }
  }

  function applyFeature(id) {
    if (id === 'autoplay') {
      if (settings.autoplay) startAutoplay();
      else stopAutoplay();
    } else if (id === 'download') {
      if (settings.download) startDownloads();
      else stopDownloads();
    } else if (id === 'hideAds') {
      applyHideAds();
    } else if (id === 'shortcuts') {
      if (!settings.shortcuts) toggleHelp(false);
    } else if (id === 'copyUrl') {
      if (settings.copyUrl) startCopy();
      else stopCopy();
    } else if (id === 'rememberPosition') {
      if (settings.rememberPosition) restoreLastPosition();
    } else if (id === 'tagBlocklist') {
      if (settings.tagBlocklist) startBlocklist();
      else stopBlocklist();
    } else if (id === 'keywordFilter') {
      if (settings.keywordFilter) startKeywordFilter();
      else stopKeywordFilter();
    } else if (id === 'markViewed') {
      if (settings.markViewed) startViewed();
      else stopViewed();
    } else if (id === 'localFavorites') {
      if (settings.localFavorites) startFavorites();
      else stopFavorites();
    } else if (id === 'autoAdvance') {
      if (settings.autoAdvance) startAutoAdvance();
      else stopAutoAdvance();
    } else if (id === 'pauseInactive') {
      if (settings.pauseInactive) startPauseInactive();
      else stopPauseInactive();
    } else if (id === 'lightbox') {
      if (!settings.lightbox) closeLightbox();
    } else if (id === 'volumeMemory') {
      if (settings.volumeMemory) {
        for (const video of document.querySelectorAll('video')) {
          if (video.id === 'rgp-lb-video') continue;
          applyVolumePreference(video);
        }
      }
    } else if (id === 'playerTweaks') {
      if (settings.playerTweaks) startPlayerTweaks();
      else stopPlayerTweaks();
    } else if (id === 'layoutModes') {
      applyLayout();
    }
    // Navigation is read directly in the keydown handler, no side effect here.
  }

  // ------------------------------------------------------------------
  // Hide ads & feed modules
  // ------------------------------------------------------------------
  const HIDE_ADS_CSS = `
    .FeedModule,
    [data-feed-item-id^="feed-module-"],
    li.sideBarItem:has(button.liveAdButton),
    button.liveAdButton {
      display: none !important;
    }
  `;

  function applyHideAds() {
    let style = document.getElementById('rgp-hide-ads-style');
    if (!settings.hideAds) {
      if (style) style.remove();
      return;
    }
    if (!style) {
      style = document.createElement('style');
      style.id = 'rgp-hide-ads-style';
      style.textContent = HIDE_ADS_CSS;
      document.head.appendChild(style);
    }
  }

  // ------------------------------------------------------------------
  // Download media (MP4 with audio / GIF without audio)
  // ------------------------------------------------------------------
  let downloadTimer = null;
  let downloadObserver = null;
  let toastTimer = null;

  function toast(message) {
    let el = document.getElementById('rgp-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'rgp-toast';
      document.body.appendChild(el);
    }
    el.className = 'rgp-toast';
    el.textContent = message;
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => el.remove(), 2600);
  }

  function mediaUrlFromCard(card) {
    const img = card.querySelector('img.Player-Poster') ||
      card.querySelector('img[src*="media.redgifs.com"]') ||
      card.querySelector('img[src*="thumbs"]');
    if (!img) return null;
    try {
      const url = new URL(img.currentSrc || img.src, location.href);
      const name = decodeURIComponent(url.pathname.split('/').pop() || '')
        .replace(/-(mobile|large|poster)\.[a-z0-9]+$/i, '.mp4');
      if (!name.endsWith('.mp4')) return null;
      return `https://media.redgifs.com/${name}`;
    } catch (_) {
      return null;
    }
  }

  function mediaUrlForDownload(card) {
    const base = mediaUrlFromCard(card);
    if (!base) return null;
    const quality = settings.mp4Quality || 'original';
    if (quality === 'mobile') return base.replace(/\.mp4$/i, '-mobile.mp4');
    if (quality === 'silent') return base.replace(/\.mp4$/i, '-silent.mp4');
    return base;
  }

  function cardCreator(card) {
    const el = card && card.querySelector(
      '.userName, [class*="userName"], [class*="username"], a[href^="/users/"]');
    return (el?.textContent || '').trim();
  }

  function sanitizeFilename(name) {
    const cleaned = String(name)
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+|\.+$/g, '');
    return cleaned || 'redgifs';
  }

  function renderFilename(card, id) {
    const template = settings.filenameTemplate ? (settings.filenameTemplateStr || '{id}') : '{id}';
    const date = new Date();
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    const creator = cardCreator(card) || 'unknown';
    const rendered = String(template)
      .replace(/\{id\}/g, id)
      .replace(/\{creator\}/g, creator)
      .replace(/\{date\}/g, `${y}-${m}-${d}`);
    return sanitizeFilename(rendered);
  }

  async function fetchMp4Blob(url) {
    const response = await fetch(url, { credentials: 'omit' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.blob();
  }

  function saveBlob(blob, filename) {
    const link = document.createElement('a');
    const objectUrl = URL.createObjectURL(blob);
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
  }

  // Minimal GIF89a encoder: median-cut palette, nearest-color mapping and LZW.
  function medianCutPalette(frames, maxColors) {
    const samples = [];
    for (const frame of frames) {
      const pixels = frame.data.length / 4;
      const step = Math.max(1, Math.floor(pixels / 400));
      for (let i = 0; i < pixels; i += step) {
        const o = i * 4;
        samples.push([frame.data[o], frame.data[o + 1], frame.data[o + 2]]);
      }
    }
    if (samples.length > 20000) {
      const stride = Math.ceil(samples.length / 20000);
      const reduced = [];
      for (let i = 0; i < samples.length; i += stride) reduced.push(samples[i]);
      samples.length = 0;
      samples.push(...reduced);
    }

    let boxes = [samples];
    while (boxes.length < maxColors) {
      let splitAt = -1;
      let bestScore = -1;
      let bestChannel = 0;
      for (let i = 0; i < boxes.length; i++) {
        const box = boxes[i];
        if (box.length < 2) continue;
        let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0;
        for (const p of box) {
          if (p[0] < rMin) rMin = p[0];
          if (p[0] > rMax) rMax = p[0];
          if (p[1] < gMin) gMin = p[1];
          if (p[1] > gMax) gMax = p[1];
          if (p[2] < bMin) bMin = p[2];
          if (p[2] > bMax) bMax = p[2];
        }
        const ranges = [rMax - rMin, gMax - gMin, bMax - bMin];
        const channel = ranges.indexOf(Math.max(...ranges));
        const score = ranges[channel] * Math.sqrt(box.length);
        if (score > bestScore) {
          bestScore = score;
          splitAt = i;
          bestChannel = channel;
        }
      }
      if (splitAt < 0) break;
      const box = boxes[splitAt];
      box.sort((a, b) => a[bestChannel] - b[bestChannel]);
      const middle = box.length >> 1;
      boxes.splice(splitAt, 1, box.slice(0, middle), box.slice(middle));
    }

    const palette = boxes.map(box => {
      let r = 0, g = 0, b = 0;
      for (const p of box) {
        r += p[0];
        g += p[1];
        b += p[2];
      }
      return [Math.round(r / box.length), Math.round(g / box.length), Math.round(b / box.length)];
    });
    while (palette.length < maxColors) palette.push([0, 0, 0]);
    return palette;
  }

  function frameIndices(frames, palette) {
    const cache = new Map();
    return frames.map(frame => {
      const indices = new Uint8Array(frame.data.length / 4);
      for (let i = 0, j = 0; i < frame.data.length; i += 4, j++) {
        const r = frame.data[i];
        const g = frame.data[i + 1];
        const b = frame.data[i + 2];
        const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        let index = cache.get(key);
        if (index === undefined) {
          let best = 0;
          let bestDistance = Infinity;
          for (let p = 0; p < palette.length; p++) {
            const c = palette[p];
            const dr = r - c[0];
            const dg = g - c[1];
            const db = b - c[2];
            const distance = dr * dr + dg * dg + db * db;
            if (distance < bestDistance) {
              bestDistance = distance;
              best = p;
            }
          }
          index = best;
          cache.set(key, index);
        }
        indices[j] = index;
      }
      return indices;
    });
  }

  function lzwEncode(minCodeSize, indices) {
    const clear = 1 << minCodeSize;
    const end = clear + 1;
    let codeSize = minCodeSize + 1;
    let nextCode = end + 1;
    const dictionary = new Map();
    const bytes = [];
    let bitBuffer = 0;
    let bitCount = 0;

    function emit(code) {
      bitBuffer |= code << bitCount;
      bitCount += codeSize;
      while (bitCount >= 8) {
        bytes.push(bitBuffer & 0xff);
        bitBuffer >>= 8;
        bitCount -= 8;
      }
    }

    emit(clear);
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const value = indices[i];
      const key = prefix * 256 + value;
      const known = dictionary.get(key);
      if (known !== undefined) {
        prefix = known;
      } else {
        emit(prefix);
        if (nextCode < 4096) {
          dictionary.set(key, nextCode++);
          if (nextCode === (1 << codeSize) && codeSize < 12) codeSize++;
        } else {
          emit(clear);
          dictionary.clear();
          codeSize = minCodeSize + 1;
          nextCode = end + 1;
        }
        prefix = value;
      }
    }
    emit(prefix);
    emit(end);
    if (bitCount > 0) bytes.push(bitBuffer & 0xff);
    return bytes;
  }

  function buildGif(frames, indicesPerFrame, palette, width, height, delayCs) {
    const compressed = indicesPerFrame.map(indices => lzwEncode(8, indices));
    let total = 6 + 7 + 768 + 19 + 1; // header, LSD, GCT, loop extension, trailer
    for (const data of compressed) {
      total += 8 + 10 + 1 + Math.ceil(data.length / 255) + data.length + 1;
    }
    const bytes = new Uint8Array(total);
    let p = 0;
    const byte = value => { bytes[p++] = value & 0xff; };
    const word = value => { bytes[p++] = value & 0xff; bytes[p++] = (value >> 8) & 0xff; };

    byte(0x47); byte(0x49); byte(0x46); byte(0x38); byte(0x39); byte(0x61); // GIF89a
    word(width);
    word(height);
    byte(0xf7); byte(0x00); byte(0x00); // global color table, 256 entries
    for (const color of palette) {
      byte(color[0]); byte(color[1]); byte(color[2]);
    }
    byte(0x21); byte(0xff); byte(0x0b); // NETSCAPE2.0: loop forever
    for (const char of 'NETSCAPE2.0') byte(char.charCodeAt(0));
    byte(0x03); byte(0x01); byte(0x00); byte(0x00); byte(0x00);
    for (const data of compressed) {
      byte(0x21); byte(0xf9); byte(0x04); byte(0x00); // graphic control extension
      word(delayCs);
      byte(0x00); byte(0x00);
      byte(0x2c); // image descriptor
      word(0); word(0); word(width); word(height);
      byte(0x00);
      byte(8); // LZW minimum code size
      for (let i = 0; i < data.length; i += 255) {
        const chunk = data.slice(i, i + 255);
        byte(chunk.length);
        for (const value of chunk) byte(value);
      }
      byte(0x00);
    }
    byte(0x3b); // trailer
    return new Blob([bytes], { type: 'image/gif' });
  }

  let mp4boxLoad = null;
  function loadMp4Box() {
    if (window.MP4Box) return Promise.resolve(true);
    if (mp4boxLoad) return mp4boxLoad;
    mp4boxLoad = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/mp4box@0.5.2/dist/mp4box.all.min.js';
      script.onload = () => window.MP4Box ? resolve(true) : reject(new Error('MP4Box not available'));
      script.onerror = () => reject(new Error('MP4Box script blocked'));
      document.head.appendChild(script);
      window.setTimeout(() => reject(new Error('MP4Box load timeout')), 15000);
    }).catch(error => {
      mp4boxLoad = null;
      throw error;
    });
    return mp4boxLoad;
  }

  function gifOptions() {
    return { ...CONFIG.gif, ...(settings.gif || {}) };
  }

  function gifTimeRange(totalDuration) {
    const gif = gifOptions();
    const total = Math.max(0.05, totalDuration || 0);
    const trim = settings.trim || {};
    let start = settings.trimClip ? Math.max(0, Number(trim.start) || 0) : 0;
    start = Math.min(start, Math.max(0, total - 0.05));
    let end;
    if (settings.trimClip && Number(trim.end) > start) end = Math.min(total, Number(trim.end));
    else end = Math.min(total, start + gif.maxSeconds);
    if (end <= start) end = Math.min(total, start + 0.1);
    return { start, end, duration: end - start };
  }

  // Fast path: demux with mp4box.js and decode frames directly with WebCodecs.
  async function extractFramesWebCodecs(arrayBuffer) {
    if (typeof VideoDecoder === 'undefined' || typeof EncodedVideoChunk === 'undefined') {
      throw new Error('WebCodecs unavailable');
    }
    await loadMp4Box();
    const buffer = arrayBuffer.slice(0);
    buffer.fileStart = 0;
    const mp4 = window.MP4Box.createFile();
    const info = await new Promise((resolve, reject) => {
      mp4.onReady = resolve;
      mp4.onError = reject;
      mp4.appendBuffer(buffer);
      mp4.flush();
    });
    const track = info.videoTracks.find(t => t.video && t.video.width);
    if (!track) throw new Error('No video track');
    const entry = mp4.getTrackById(track.id).mdia.minf.stbl.stsd.entries[0];
    const avc = entry.avcC || entry.hvcC;
    if (!avc) throw new Error('No codec description');
    // The avcC box body is the decoder description; mp4box's parsed SPS/PPS
    // fields are not reliable across versions, so slice the raw box bytes.
    const description = new Uint8Array(buffer.slice(avc.start + avc.hdr_size, avc.start + avc.size));
    const samples = await new Promise(resolve => {
      mp4.setExtractionOptions(track.id, null, { nbSamples: 100000 });
      mp4.start();
      mp4.onSamples = (id, user, list) => resolve(list);
      mp4.flush();
    });
    if (!samples.length) throw new Error('No samples');
    const last = samples[samples.length - 1];
    const total = last.cts / last.timescale;
    const range = gifTimeRange(total);
    const fps = gifOptions().fps;
    const scale = Math.min(1, gifOptions().maxWidth / track.video.width);
    const width = Math.max(1, Math.round(track.video.width * scale));
    const height = Math.max(1, Math.round(track.video.height * scale));
    const targets = Array.from(
      { length: Math.max(1, Math.ceil(range.duration * fps)) },
      (_, i) => Math.max(range.start, Math.min(range.end - 0.05, range.start + i / fps))
    );

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const frames = [];
    let targetIndex = 0;
    const errors = [];
    const decoder = new VideoDecoder({
      output: frame => {
        if (targetIndex < targets.length && frame.timestamp / 1e6 >= targets[targetIndex]) {
          ctx.drawImage(frame, 0, 0, width, height);
          frames.push({ data: ctx.getImageData(0, 0, width, height).data });
          targetIndex++;
        }
        frame.close();
      },
      error: error => errors.push(String(error)),
    });
    try {
      decoder.configure({
        codec: track.codec,
        codedWidth: track.video.width,
        codedHeight: track.video.height,
        description,
      });
      for (const sample of samples) {
        const seconds = sample.cts / sample.timescale;
        if (seconds > range.end + 0.1) break;
        decoder.decode(new EncodedVideoChunk({
          type: sample.is_sync ? 'key' : 'delta',
          timestamp: Math.round(seconds * 1e6),
          duration: Math.round(sample.duration / sample.timescale * 1e6),
          data: sample.data,
        }));
      }
      await decoder.flush();
    } finally {
      if (decoder.state !== 'closed') decoder.close();
    }
    if (errors.length) throw new Error(errors[0]);
    if (!frames.length) throw new Error('No frames decoded');
    return { frames, width, height };
  }

  // Fallback: seek the video element and read frames back through canvas.
  async function extractFramesVideo(arrayBuffer) {
    const sourceUrl = URL.createObjectURL(new Blob([arrayBuffer]));
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = sourceUrl;
    try {
      await new Promise((resolve, reject) => {
        video.onloadedmetadata = resolve;
        video.onerror = () => reject(new Error('Could not decode video'));
        video.load();
      });
      const range = gifTimeRange(video.duration || gifOptions().maxSeconds);
      const scale = Math.min(1, gifOptions().maxWidth / video.videoWidth);
      const width = Math.max(1, Math.round(video.videoWidth * scale));
      const height = Math.max(1, Math.round(video.videoHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const frames = [];
      const count = Math.max(1, Math.ceil(range.duration * gifOptions().fps));
      for (let i = 0; i < count; i++) {
        const time = Math.max(range.start, Math.min(range.end - 0.05, range.start + i / gifOptions().fps));
        video.currentTime = time;
        await Promise.race([
          new Promise(resolve => video.addEventListener('seeked', resolve, { once: true })),
          new Promise(resolve => window.setTimeout(resolve, 1500)),
        ]);
        ctx.drawImage(video, 0, 0, width, height);
        frames.push({ data: ctx.getImageData(0, 0, width, height).data });
      }
      return { frames, width, height };
    } finally {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(sourceUrl);
    }
  }

  async function makeGifBlob(mp4Blob) {
    const arrayBuffer = await mp4Blob.arrayBuffer();
    let extracted;
    try {
      extracted = await extractFramesWebCodecs(arrayBuffer);
    } catch (_) {
      extracted = await extractFramesVideo(arrayBuffer);
    }
    const { frames, width, height } = extracted;
    const palette = medianCutPalette(frames, 256);
    const indices = frameIndices(frames, palette);
    const delayCs = Math.max(2, Math.round(100 / gifOptions().fps));
    return buildGif(frames, indices, palette, width, height, delayCs);
  }

  function setButtonState(button, text, busy) {
    const label = button.querySelector('.label');
    if (label) label.textContent = text;
    else button.textContent = text;
    button.classList.toggle('busy', !!busy);
  }

  async function handleDownload(button, card, kind) {
    if (button.disabled) return;
    const url = kind === 'mp4' ? mediaUrlForDownload(card) : mediaUrlFromCard(card);
    if (!url) {
      toast('No media URL found on this post');
      return;
    }
    button.disabled = true;
    setButtonState(button, '...', true);
    try {
      const blob = await fetchMp4Blob(url);
      const rawId = card.dataset.feedItemId || url.split('/').pop().replace(/\.mp4$/i, '').replace(/-(mobile|silent)$/i, '');
      const name = renderFilename(card, rawId);
      if (kind === 'mp4') {
        saveBlob(blob, `${name}.mp4`);
        toast('MP4 downloaded (with audio)');
      } else {
        const gif = await makeGifBlob(blob);
        saveBlob(gif, `${name}.gif`);
        toast('GIF downloaded (no audio)');
      }
      setButtonState(button, 'OK', false);
    } catch (error) {
      setButtonState(button, 'ERR', false);
      toast(`Download failed: ${error.message}`);
    } finally {
      window.setTimeout(() => {
        button.disabled = false;
        setButtonState(button, kind === 'mp4' ? 'MP4' : 'GIF', false);
      }, 1800);
    }
  }

  const DOWNLOAD_ICON = ['M12 3v11m0 0l4-4m-4 4l-4-4M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2'];
  const LINK_ICON = [
    'M10 13a5 5 0 007.54.54l2-2a5 5 0 00-7.07-7.07l-1.15 1.15',
    'M14 11a5 5 0 00-7.54-.54l-2 2a5 5 0 007.07 7.07l1.14-1.14',
  ];

  function createSidebarButton({ attr, value, label, title, iconPaths, onClick }) {
    const button = document.createElement('button');
    button.type = 'button';
    // Reuse the site's button class so sizing, color and label styling match.
    button.className = 'LikeButton rgp-dl-btn';
    button.setAttribute(attr, value);
    button.title = title;
    button.setAttribute('aria-label', title);

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '32');
    svg.setAttribute('height', '32');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    for (const d of iconPaths) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      path.setAttribute('stroke', '#EFEEF0');
      path.setAttribute('stroke-width', '2');
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      svg.appendChild(path);
    }

    const labelEl = document.createElement('span');
    labelEl.className = 'label';
    labelEl.textContent = label;
    button.append(svg, labelEl);
    button.addEventListener('click', event => {
      event.stopPropagation();
      onClick(button);
    });
    return button;
  }

  function sidebarAnchor(sidebar, selectors) {
    // insertBefore requires a direct child; querySelector can match a nested
    // button from another module, so resolve the owning <li> first.
    const child = [...sidebar.children].find(li =>
      selectors.some(selector => li.querySelector(selector)) ||
      li.querySelector('button.MoreButton'));
    return child || null;
  }

  function makeSidebarButton(card, kind) {
    const title = kind === 'mp4' ? 'Download MP4 (with audio)' : 'Download GIF (no audio)';
    return createSidebarButton({
      attr: 'data-rgp-download',
      value: kind,
      label: kind.toUpperCase(),
      title,
      iconPaths: DOWNLOAD_ICON,
      onClick: button => handleDownload(button, card, kind),
    });
  }

  function addDownloadButtons(card) {
    const sidebar = card.querySelector('.sideBar');
    if (!sidebar || !mediaUrlFromCard(card)) return;
    if (sidebar.querySelector('[data-rgp-download]')) return;
    const anchor = sidebarAnchor(sidebar, ['[data-rgp-copy]']);
    for (const kind of ['mp4', 'gif']) {
      const item = document.createElement('li');
      item.className = 'sideBarItem';
      item.appendChild(makeSidebarButton(card, kind));
      sidebar.insertBefore(item, anchor);
    }
  }

  function sweepDownloads() {
    for (const card of document.querySelectorAll(CONFIG.cardSelector)) {
      addDownloadButtons(card);
    }
  }

  function startDownloads() {
    if (downloadTimer) return;
    downloadObserver = new MutationObserver(() => sweepDownloads());
    downloadObserver.observe(document.documentElement, { childList: true, subtree: true });
    downloadTimer = window.setInterval(sweepDownloads, CONFIG.downloadSweepMs);
    sweepDownloads();
  }

  function stopDownloads() {
    if (downloadTimer) {
      window.clearInterval(downloadTimer);
      downloadTimer = null;
    }
    if (downloadObserver) {
      downloadObserver.disconnect();
      downloadObserver = null;
    }
    for (const button of document.querySelectorAll('[data-rgp-download]')) {
      button.closest('li')?.remove();
    }
  }

  // ------------------------------------------------------------------
  // Copy direct media URL
  // ------------------------------------------------------------------
  let copyTimer = null;
  let copyObserver = null;

  async function copyMediaUrl(card) {
    const url = mediaUrlForDownload(card);
    if (!url) {
      toast('No media URL found on this post');
      return;
    }
    toast((await copyText(url)) ? 'Media URL copied' : 'Could not copy URL');
  }

  function addCopyButton(card) {
    const sidebar = card.querySelector('.sideBar');
    if (!sidebar || !mediaUrlFromCard(card)) return;
    if (sidebar.querySelector('[data-rgp-copy]')) return;
    const anchor = sidebarAnchor(sidebar, ['[data-rgp-download]']);
    const item = document.createElement('li');
    item.className = 'sideBarItem';
    item.appendChild(createSidebarButton({
      attr: 'data-rgp-copy',
      value: 'url',
      label: 'URL',
      title: 'Copy direct MP4 URL',
      iconPaths: LINK_ICON,
      onClick: () => copyMediaUrl(card),
    }));
    sidebar.insertBefore(item, anchor);
  }

  function sweepCopy() {
    for (const card of document.querySelectorAll(CONFIG.cardSelector)) {
      addCopyButton(card);
    }
  }

  function startCopy() {
    if (copyTimer) return;
    copyObserver = new MutationObserver(() => sweepCopy());
    copyObserver.observe(document.documentElement, { childList: true, subtree: true });
    copyTimer = window.setInterval(sweepCopy, CONFIG.downloadSweepMs);
    sweepCopy();
  }

  function stopCopy() {
    if (copyTimer) {
      window.clearInterval(copyTimer);
      copyTimer = null;
    }
    if (copyObserver) {
      copyObserver.disconnect();
      copyObserver = null;
    }
    for (const button of document.querySelectorAll('[data-rgp-copy]')) {
      button.closest('li')?.remove();
    }
  }

  // ------------------------------------------------------------------
  // Tag / creator blocklist
  // ------------------------------------------------------------------
  let blockTimer = null;
  let blockObserver = null;

  function blockTerms() {
    return (settings.blocklist || [])
      .map(term => String(term).toLowerCase().replace(/^#/, '').trim())
      .filter(Boolean);
  }

  function ensureBlockStyle() {
    if (document.getElementById('rgp-blocklist-style')) return;
    const style = document.createElement('style');
    style.id = 'rgp-blocklist-style';
    style.textContent = '[data-rgp-blocked] { display: none !important; }';
    document.head.appendChild(style);
  }

  function cardBlockInfo(card) {
    const tokens = new Set();
    for (const match of (card.innerText || '').matchAll(/#([^\s#]+)/g)) {
      tokens.add(match[1].toLowerCase());
    }
    for (const el of card.querySelectorAll('.tags li, .tags a, .tag')) {
      const token = (el.textContent || '').trim().replace(/^#/, '').toLowerCase();
      if (token) tokens.add(token);
    }
    const userEl = card.querySelector(
      '.userName, [class*="userName"], [class*="username"], a[href^="/users/"]');
    return { tokens, creator: (userEl?.textContent || '').trim().toLowerCase() };
  }

  function matchesBlocklist(card, terms) {
    const { tokens, creator } = cardBlockInfo(card);
    return terms.some(term => tokens.has(term) || (creator && creator.includes(term)));
  }

  function sweepBlocklist() {
    if (!settings.tagBlocklist) return;
    const terms = blockTerms();
    for (const card of document.querySelectorAll(CONFIG.cardSelector)) {
      if (/^feed-module-/.test(card.dataset.feedItemId || '')) continue;
      if (terms.length && matchesBlocklist(card, terms)) {
        card.setAttribute('data-rgp-blocked', '');
      } else {
        card.removeAttribute('data-rgp-blocked');
      }
    }
  }

  function startBlocklist() {
    if (blockTimer) return;
    ensureBlockStyle();
    blockObserver = new MutationObserver(() => sweepBlocklist());
    blockObserver.observe(document.documentElement, { childList: true, subtree: true });
    blockTimer = window.setInterval(sweepBlocklist, CONFIG.downloadSweepMs);
    sweepBlocklist();
  }

  function stopBlocklist() {
    if (blockTimer) {
      window.clearInterval(blockTimer);
      blockTimer = null;
    }
    if (blockObserver) {
      blockObserver.disconnect();
      blockObserver = null;
    }
    for (const card of document.querySelectorAll('[data-rgp-blocked]')) {
      card.removeAttribute('data-rgp-blocked');
    }
    document.getElementById('rgp-blocklist-style')?.remove();
  }

  // ------------------------------------------------------------------
  // Keyword filter
  // ------------------------------------------------------------------
  let keywordTimer = null;
  let keywordObserver = null;

  function keywordTerms() {
    return (settings.keywords || [])
      .map(term => String(term).toLowerCase().trim())
      .filter(Boolean);
  }

  function ensureKeywordStyle() {
    if (document.getElementById('rgp-keyword-style')) return;
    const style = document.createElement('style');
    style.id = 'rgp-keyword-style';
    style.textContent = '[data-rgp-keyword-hidden] { display: none !important; }';
    document.head.appendChild(style);
  }

  function sweepKeywords() {
    if (!settings.keywordFilter) return;
    const terms = keywordTerms();
    for (const card of document.querySelectorAll(CONFIG.cardSelector)) {
      if (/^feed-module-/.test(card.dataset.feedItemId || '')) continue;
      const text = (card.innerText || '').toLowerCase();
      if (terms.length && terms.some(term => text.includes(term))) {
        card.setAttribute('data-rgp-keyword-hidden', '');
      } else {
        card.removeAttribute('data-rgp-keyword-hidden');
      }
    }
  }

  function startKeywordFilter() {
    if (keywordTimer) return;
    ensureKeywordStyle();
    keywordObserver = new MutationObserver(() => sweepKeywords());
    keywordObserver.observe(document.documentElement, { childList: true, subtree: true });
    keywordTimer = window.setInterval(sweepKeywords, CONFIG.downloadSweepMs);
    sweepKeywords();
  }

  function stopKeywordFilter() {
    if (keywordTimer) {
      window.clearInterval(keywordTimer);
      keywordTimer = null;
    }
    if (keywordObserver) {
      keywordObserver.disconnect();
      keywordObserver = null;
    }
    for (const card of document.querySelectorAll('[data-rgp-keyword-hidden]')) {
      card.removeAttribute('data-rgp-keyword-hidden');
    }
    document.getElementById('rgp-keyword-style')?.remove();
  }

  // ------------------------------------------------------------------
  // Mark as viewed
  // ------------------------------------------------------------------
  let viewedTimer = null;
  let viewedObserver = null;
  let viewedSet = null;

  function getViewedSet() {
    if (!viewedSet) {
      try {
        const raw = localStorage.getItem(CONFIG.viewedKey);
        const list = raw ? JSON.parse(raw) : [];
        viewedSet = new Set(Array.isArray(list) ? list : []);
      } catch (_) {
        viewedSet = new Set();
      }
    }
    return viewedSet;
  }

  function saveViewedSet() {
    try {
      localStorage.setItem(CONFIG.viewedKey, JSON.stringify([...getViewedSet()]));
    } catch (_) { /* storage unavailable */ }
  }

  function addViewed(id) {
    if (!id) return;
    const set = getViewedSet();
    if (set.has(id)) return;
    set.add(id);
    if (set.size > 5000) {
      const iterator = set.values();
      while (set.size > 5000) set.delete(iterator.next().value);
    }
    saveViewedSet();
  }

  function markViewedCard(card) {
    if (!settings.markViewed || !card) return;
    const id = card.dataset.feedItemId;
    if (!id) return;
    addViewed(id);
    card.setAttribute('data-rgp-viewed', '');
  }

  function ensureViewedStyle() {
    if (document.getElementById('rgp-viewed-style')) return;
    const style = document.createElement('style');
    style.id = 'rgp-viewed-style';
    style.textContent = `
      [data-rgp-viewed]:not([data-rgpn-selected]):not(.GifPreview_isActive) {
        opacity: .45 !important;
      }
    `;
    document.head.appendChild(style);
  }

  function sweepViewed() {
    if (!settings.markViewed) return;
    const active = document.querySelector('.GifPreview_isActive');
    if (active && active.dataset.feedItemId) addViewed(active.dataset.feedItemId);
    const set = getViewedSet();
    for (const card of document.querySelectorAll(CONFIG.cardSelector)) {
      if (/^feed-module-/.test(card.dataset.feedItemId || '')) continue;
      if (set.has(card.dataset.feedItemId)) card.setAttribute('data-rgp-viewed', '');
      else card.removeAttribute('data-rgp-viewed');
    }
  }

  function startViewed() {
    if (viewedTimer) return;
    ensureViewedStyle();
    viewedObserver = new MutationObserver(() => sweepViewed());
    viewedObserver.observe(document.documentElement, { childList: true, subtree: true });
    viewedTimer = window.setInterval(sweepViewed, CONFIG.downloadSweepMs);
    sweepViewed();
  }

  function stopViewed() {
    if (viewedTimer) {
      window.clearInterval(viewedTimer);
      viewedTimer = null;
    }
    if (viewedObserver) {
      viewedObserver.disconnect();
      viewedObserver = null;
    }
    for (const card of document.querySelectorAll('[data-rgp-viewed]')) {
      card.removeAttribute('data-rgp-viewed');
    }
    document.getElementById('rgp-viewed-style')?.remove();
  }

  // ------------------------------------------------------------------
  // Local favorites
  // ------------------------------------------------------------------
  let favTimer = null;
  let favObserver = null;
  let favoritesListEl = null;
  const STAR_ICON = ['M12 3l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.8 6.2 20.9l1.1-6.5L2.6 9.8l6.5-.9L12 3z'];

  function favoriteIds() {
    return Array.isArray(settings.favorites) ? settings.favorites : [];
  }

  function isFavorite(id) {
    return favoriteIds().includes(id);
  }

  function setFavorite(id, on) {
    const list = new Set(favoriteIds());
    if (on) list.add(id);
    else list.delete(id);
    settings.favorites = [...list];
    saveSettings();
    updateFavoriteButtons();
    renderFavoritesPanel();
  }

  function updateFavoriteButtons() {
    for (const button of document.querySelectorAll('[data-rgp-fav]')) {
      const fav = isFavorite(button.dataset.rgpFav);
      const label = button.querySelector('.label');
      const text = fav ? 'SAVED' : 'FAV';
      // Only touch the DOM when values change; any childList mutation would
      // retrigger the MutationObserver and cause an infinite loop.
      if (label && label.textContent !== text) label.textContent = text;
      const title = fav ? 'Remove from favorites' : 'Add to favorites';
      if (button.title !== title) {
        button.title = title;
        button.setAttribute('aria-label', title);
      }
      const pressed = fav ? 'true' : 'false';
      if (button.getAttribute('aria-pressed') !== pressed) {
        button.setAttribute('aria-pressed', pressed);
      }
    }
  }

  function renderFavoritesPanel() {
    const list = favoritesListEl || document.getElementById('rgp-favorites-list');
    if (!list) return;
    list.textContent = '';
    const favs = favoriteIds();
    if (!favs.length) {
      const empty = document.createElement('div');
      empty.className = 'rgp-extra-note';
      empty.textContent = 'No favorites yet.';
      list.appendChild(empty);
      return;
    }
    for (const id of favs) {
      const row = document.createElement('div');
      row.className = 'rgp-fav-row';
      const link = document.createElement('a');
      link.href = `/watch/${id}`;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = id;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'rgp-fav-remove';
      remove.textContent = '\u00d7';
      remove.title = 'Remove from favorites';
      remove.addEventListener('click', () => {
        setFavorite(id, false);
        toast('Removed from favorites');
      });
      row.append(link, remove);
      list.appendChild(row);
    }
  }

  function addFavoriteButton(card) {
    const sidebar = card.querySelector('.sideBar');
    if (!sidebar || !mediaUrlFromCard(card)) return;
    if (sidebar.querySelector('[data-rgp-fav]')) return;
    const id = card.dataset.feedItemId;
    if (!id) return;
    const anchor = sidebarAnchor(sidebar, ['[data-rgp-copy]', '[data-rgp-download]']);
    const item = document.createElement('li');
    item.className = 'sideBarItem';
    const button = createSidebarButton({
      attr: 'data-rgp-fav',
      value: id,
      label: isFavorite(id) ? 'SAVED' : 'FAV',
      title: isFavorite(id) ? 'Remove from favorites' : 'Add to favorites',
      iconPaths: STAR_ICON,
      onClick: () => {
        const now = !isFavorite(id);
        setFavorite(id, now);
        toast(now ? 'Added to favorites' : 'Removed from favorites');
      },
    });
    button.setAttribute('aria-pressed', isFavorite(id) ? 'true' : 'false');
    item.appendChild(button);
    sidebar.insertBefore(item, anchor);
  }

  function sweepFavorites() {
    for (const card of document.querySelectorAll(CONFIG.cardSelector)) {
      addFavoriteButton(card);
    }
    updateFavoriteButtons();
  }

  function startFavorites() {
    if (favTimer) return;
    favObserver = new MutationObserver(() => sweepFavorites());
    favObserver.observe(document.documentElement, { childList: true, subtree: true });
    favTimer = window.setInterval(sweepFavorites, CONFIG.downloadSweepMs);
    sweepFavorites();
    renderFavoritesPanel();
  }

  function stopFavorites() {
    if (favTimer) {
      window.clearInterval(favTimer);
      favTimer = null;
    }
    if (favObserver) {
      favObserver.disconnect();
      favObserver = null;
    }
    for (const button of document.querySelectorAll('[data-rgp-fav]')) {
      button.closest('li')?.remove();
    }
  }

  // ------------------------------------------------------------------
  // Bulk download
  // ------------------------------------------------------------------
  let bulkRunning = false;

  async function bulkDownloadAll() {
    if (bulkRunning) return;
    const items = [];
    const seen = new Set();
    for (const card of document.querySelectorAll(CONFIG.cardSelector)) {
      if (/^feed-module-/.test(card.dataset.feedItemId || '')) continue;
      const url = mediaUrlForDownload(card);
      if (url && !seen.has(url)) {
        seen.add(url);
        items.push({ url, card });
      }
    }
    if (!items.length) {
      toast('No loaded posts found');
      return;
    }
    const button = document.getElementById('rgp-bulk-btn');
    bulkRunning = true;
    if (button) button.disabled = true;
    let done = 0;
    let failed = 0;
    try {
      for (let i = 0; i < items.length; i++) {
        if (!settings.bulkDownload) {
          toast('Bulk download cancelled');
          break;
        }
        if (button) button.textContent = `Downloading ${i + 1}/${items.length}...`;
        try {
          const { url, card } = items[i];
          const blob = await fetchMp4Blob(url);
          const rawId = card.dataset.feedItemId || url.split('/').pop().replace(/\.mp4$/i, '').replace(/-(mobile|silent)$/i, '');
          const name = renderFilename(card, rawId);
          saveBlob(blob, `${name}.mp4`);
          done++;
        } catch (_) {
          failed++;
        }
        if (i < items.length - 1) {
          await new Promise(resolve => window.setTimeout(resolve, CONFIG.bulkDelayMs));
        }
      }
    } finally {
      bulkRunning = false;
      if (button) {
        button.disabled = false;
        button.textContent = 'Download all loaded (MP4)';
      }
      if (done || failed) {
        toast(failed ? `Bulk done: ${done} ok, ${failed} failed` : `Bulk downloaded ${done} file(s)`);
      }
    }
  }

  // ------------------------------------------------------------------
  // Lightbox preview
  // ------------------------------------------------------------------
  function ensureLightbox() {
    if (document.getElementById('rgp-lightbox')) return;
    const overlay = document.createElement('div');
    overlay.id = 'rgp-lightbox';
    overlay.hidden = true;
    const box = document.createElement('div');
    box.className = 'rgp-lb-box';
    const video = document.createElement('video');
    video.id = 'rgp-lb-video';
    video.controls = true;
    video.loop = true;
    video.playsInline = true;
    video.autoplay = true;
    video.muted = true;
    const caption = document.createElement('div');
    caption.id = 'rgp-lb-caption';
    caption.className = 'rgp-lb-caption';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'rgp-lb-close';
    close.textContent = '\u00d7';
    close.title = 'Close (Esc)';
    close.addEventListener('click', closeLightbox);
    box.append(video, caption, close);
    overlay.appendChild(box);
    overlay.addEventListener('click', event => {
      if (event.target === overlay) closeLightbox();
    });
    document.body.appendChild(overlay);
  }

  function selectedCardForLightbox() {
    const id = selectedPostId();
    if (id) {
      const card = [...document.querySelectorAll(CONFIG.cardSelector)]
        .find(c => c.dataset.feedItemId === id);
      if (card && mediaUrlFromCard(card)) return card;
    }
    return document.querySelector('.GifPreview_isActive');
  }

  function updateLightbox() {
    const overlay = document.getElementById('rgp-lightbox');
    if (!overlay || overlay.hidden) return;
    const card = selectedCardForLightbox();
    const url = card ? mediaUrlFromCard(card) : null;
    const video = document.getElementById('rgp-lb-video');
    const caption = document.getElementById('rgp-lb-caption');
    if (!url) {
      toast('No media for this post');
      closeLightbox();
      return;
    }
    if (video.dataset.src !== url) {
      video.dataset.src = url;
      video.src = url;
      video.muted = true;
      try {
        const result = video.play();
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch (_) { /* autoplay blocked until user interaction */ }
    }
    caption.textContent = `${card.dataset.feedItemId} - Up/Down move - Esc close`;
  }

  function openLightbox() {
    if (!settings.lightbox) return;
    ensureLightbox();
    const overlay = document.getElementById('rgp-lightbox');
    overlay.hidden = false;
    updateLightbox();
  }

  function closeLightbox() {
    const overlay = document.getElementById('rgp-lightbox');
    if (overlay) overlay.hidden = true;
    const video = document.getElementById('rgp-lb-video');
    if (video) {
      try { video.pause(); } catch (_) {}
      video.removeAttribute('src');
      video.dataset.src = '';
      try { video.load(); } catch (_) {}
    }
  }

  // ------------------------------------------------------------------
  // Player tweaks (force HD + playback speed)
  // ------------------------------------------------------------------
  let playerTimer = null;
  let playerObserver = null;

  function sweepPlayerTweaks() {
    if (!settings.playerTweaks) return;
    const speed = Number(settings.playbackSpeed) || 1;
    for (const video of document.querySelectorAll('video')) {
      if (video.id === 'rgp-lb-video') continue;
      if (video.playbackRate !== speed) {
        try { video.playbackRate = speed; } catch (_) {}
      }
    }
    if (!settings.hdPlayback) return;
    const selected = navState.selectedId
      ? [...document.querySelectorAll(CONFIG.cardSelector)].find(c => c.dataset.feedItemId === navState.selectedId)
      : null;
    const active = document.querySelector('.GifPreview_isActive') || selected;
    if (!active) return;
    const video = active.querySelector('video');
    const cardId = active.dataset.feedItemId || '';
    if (!video || !cardId) return;
    if (video.dataset.rgpHdFor === cardId) return;
    const source = video.currentSrc || video.src || '';
    const mp4 = mediaUrlFromCard(active);
    if (!mp4 || !/^blob:/.test(source)) return;
    video.dataset.rgpHdFor = cardId;
    try {
      video.src = mp4;
      video.loop = !settings.autoAdvance;
      if (settings.autoAdvance) video.removeAttribute('loop');
      if (settings.volumeMemory) {
        applyVolumePreference(video);
      } else {
        video.muted = true;
      }
      const result = video.play();
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch (_) { /* leave the site's source if direct playback fails */ }
  }

  function startPlayerTweaks() {
    if (playerTimer) return;
    playerObserver = new MutationObserver(() => sweepPlayerTweaks());
    playerObserver.observe(document.documentElement, { childList: true, subtree: true });
    playerTimer = window.setInterval(sweepPlayerTweaks, CONFIG.downloadSweepMs);
    sweepPlayerTweaks();
  }

  function stopPlayerTweaks() {
    if (playerTimer) {
      window.clearInterval(playerTimer);
      playerTimer = null;
    }
    if (playerObserver) {
      playerObserver.disconnect();
      playerObserver = null;
    }
    for (const video of document.querySelectorAll('video')) {
      if (video.id === 'rgp-lb-video') continue;
      try { video.playbackRate = 1; } catch (_) {}
    }
  }

  // ------------------------------------------------------------------
  // Layout modes
  // ------------------------------------------------------------------
  function applyLayout() {
    const existing = document.getElementById('rgp-layout-style');
    if (existing) existing.remove();
    if (!settings.layoutModes || !settings.layoutMode || settings.layoutMode === 'default') return;
    const mode = settings.layoutMode;
    const wide = mode === 'theater' || mode === 'theater-clean';
    const clean = mode === 'clean' || mode === 'theater-clean';
    const css = [
      wide ? `
        .previewFeed {
          width: min(900px, calc(100vw - 240px)) !important;
          max-width: none !important;
          margin-left: auto !important;
          margin-right: auto !important;
        }
        .homeFeed, .page.homePage.feed { width: 100% !important; max-width: none !important; }
      ` : '',
      clean ? `
        .topNav, .ApplicationFooter, .fullScreenNav, .legalLinks { display: none !important; }
      ` : '',
    ].join('\n');
    const style = document.createElement('style');
    style.id = 'rgp-layout-style';
    style.textContent = css;
    document.head.appendChild(style);
  }

  // ------------------------------------------------------------------
  // Control panel
  // ------------------------------------------------------------------
  function updateExtrasVisibility() {
    for (const el of document.querySelectorAll('[data-rgp-extra]')) {
      el.hidden = !settings[el.dataset.rgpExtra];
    }
  }

  function buildExtras(container) {
    const section = document.createElement('div');
    section.className = 'rgp-extra';
    section.dataset.rgpExtra = 'tagBlocklist';
    const title = document.createElement('div');
    title.className = 'rgp-extra-title';
    title.textContent = 'Blocked tags / creators';
    const textarea = document.createElement('textarea');
    textarea.id = 'rgp-blocklist-input';
    textarea.placeholder = 'tag or creator, one per line';
    textarea.value = (settings.blocklist || []).join('\n');
    textarea.addEventListener('input', () => {
      settings.blocklist = textarea.value.split(/[\n,]+/).map(s => s.trim()).filter(Boolean);
      saveSettings();
      sweepBlocklist();
    });
    const note = document.createElement('div');
    note.className = 'rgp-extra-note';
    note.textContent = 'One tag or creator per line (commas also work). Matching posts are hidden.';
    section.append(title, textarea, note);
    container.appendChild(section);

    const keywordSection = document.createElement('div');
    keywordSection.className = 'rgp-extra';
    keywordSection.dataset.rgpExtra = 'keywordFilter';
    const keywordTitle = document.createElement('div');
    keywordTitle.className = 'rgp-extra-title';
    keywordTitle.textContent = 'Blocked keywords';
    const keywordInput = document.createElement('textarea');
    keywordInput.id = 'rgp-keyword-input';
    keywordInput.placeholder = 'keyword or phrase, one per line';
    keywordInput.value = (settings.keywords || []).join('\n');
    keywordInput.addEventListener('input', () => {
      settings.keywords = keywordInput.value.split(/\n+/).map(s => s.trim()).filter(Boolean);
      saveSettings();
      sweepKeywords();
    });
    const keywordNote = document.createElement('div');
    keywordNote.className = 'rgp-extra-note';
    keywordNote.textContent = 'One keyword per line. Posts whose text contains any keyword are hidden.';
    keywordSection.append(keywordTitle, keywordInput, keywordNote);
    container.appendChild(keywordSection);

    const favSection = document.createElement('div');
    favSection.className = 'rgp-extra';
    favSection.dataset.rgpExtra = 'localFavorites';
    const favTitle = document.createElement('div');
    favTitle.className = 'rgp-extra-title';
    favTitle.textContent = 'Favorites';
    favoritesListEl = document.createElement('div');
    favoritesListEl.id = 'rgp-favorites-list';
    favSection.append(favTitle, favoritesListEl);
    container.appendChild(favSection);
    renderFavoritesPanel();

    const bulkSection = document.createElement('div');
    bulkSection.className = 'rgp-extra';
    bulkSection.dataset.rgpExtra = 'bulkDownload';
    const bulkTitle = document.createElement('div');
    bulkTitle.className = 'rgp-extra-title';
    bulkTitle.textContent = 'Bulk download';
    const bulkButton = document.createElement('button');
    bulkButton.type = 'button';
    bulkButton.id = 'rgp-bulk-btn';
    bulkButton.className = 'rgp-extra-btn';
    bulkButton.textContent = 'Download all loaded (MP4)';
    bulkButton.addEventListener('click', bulkDownloadAll);
    const bulkNote = document.createElement('div');
    bulkNote.className = 'rgp-extra-note';
    bulkNote.textContent = 'Sequentially downloads every post currently loaded in the feed, one every 0.6s.';
    bulkSection.append(bulkTitle, bulkButton, bulkNote);
    container.appendChild(bulkSection);

    const qualitySection = document.createElement('div');
    qualitySection.className = 'rgp-extra';
    qualitySection.dataset.rgpExtra = 'qualityChoice';
    const qualityTitle = document.createElement('div');
    qualityTitle.className = 'rgp-extra-title';
    qualityTitle.textContent = 'MP4 quality';
    const qualitySelect = document.createElement('select');
    qualitySelect.id = 'rgp-quality-select';
    for (const [value, label] of [
      ['original', 'Original (HD, with audio)'],
      ['mobile', 'Mobile (smaller file, with audio)'],
      ['silent', 'Silent (no audio)'],
    ]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      option.selected = (settings.mp4Quality || 'original') === value;
      qualitySelect.appendChild(option);
    }
    qualitySelect.addEventListener('change', () => {
      settings.mp4Quality = qualitySelect.value;
      saveSettings();
    });
    qualitySection.append(qualityTitle, qualitySelect);
    container.appendChild(qualitySection);

    const gifSection = document.createElement('div');
    gifSection.className = 'rgp-extra';
    gifSection.dataset.rgpExtra = 'gifOptions';
    const gifTitle = document.createElement('div');
    gifTitle.className = 'rgp-extra-title';
    gifTitle.textContent = 'GIF options';
    gifSection.appendChild(gifTitle);
    for (const [key, label, min, max] of [
      ['fps', 'FPS', 1, 30],
      ['maxWidth', 'Width (px)', 100, 1200],
      ['maxSeconds', 'Max seconds', 1, 30],
    ]) {
      const field = document.createElement('div');
      field.className = 'rgp-extra-field';
      const labelEl = document.createElement('label');
      labelEl.textContent = label;
      const input = document.createElement('input');
      input.type = 'number';
      input.min = String(min);
      input.max = String(max);
      input.value = String(gifOptions()[key]);
      input.dataset.gifOption = key;
      input.addEventListener('change', () => {
        const value = Number(input.value);
        if (!Number.isFinite(value)) return;
        const clamped = Math.min(max, Math.max(min, value));
        input.value = String(clamped);
        settings.gif = { ...gifOptions(), [key]: clamped };
        saveSettings();
      });
      field.append(labelEl, input);
      gifSection.appendChild(field);
    }
    const gifNote = document.createElement('div');
    gifNote.className = 'rgp-extra-note';
    gifNote.textContent = 'Applied to the next GIF generated. Lower FPS/width/size is faster.';
    gifSection.appendChild(gifNote);
    container.appendChild(gifSection);

    const filenameSection = document.createElement('div');
    filenameSection.className = 'rgp-extra';
    filenameSection.dataset.rgpExtra = 'filenameTemplate';
    const filenameTitle = document.createElement('div');
    filenameTitle.className = 'rgp-extra-title';
    filenameTitle.textContent = 'Filename template';
    const filenameInput = document.createElement('input');
    filenameInput.type = 'text';
    filenameInput.id = 'rgp-filename-input';
    filenameInput.value = settings.filenameTemplateStr || '{id}';
    filenameInput.placeholder = '{creator}-{id}';
    filenameInput.addEventListener('input', () => {
      settings.filenameTemplateStr = filenameInput.value;
      saveSettings();
    });
    const filenameNote = document.createElement('div');
    filenameNote.className = 'rgp-extra-note';
    filenameNote.textContent = 'Placeholders: {id}, {creator}, {date}. Used for MP4 and GIF downloads.';
    filenameSection.append(filenameTitle, filenameInput, filenameNote);
    container.appendChild(filenameSection);

    const trimSection = document.createElement('div');
    trimSection.className = 'rgp-extra';
    trimSection.dataset.rgpExtra = 'trimClip';
    const trimTitle = document.createElement('div');
    trimTitle.className = 'rgp-extra-title';
    trimTitle.textContent = 'GIF trim / clip';
    trimSection.appendChild(trimTitle);
    for (const [key, label] of [['start', 'Start (s)'], ['end', 'End (s)']]) {
      const field = document.createElement('div');
      field.className = 'rgp-extra-field';
      const labelEl = document.createElement('label');
      labelEl.textContent = label;
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '0';
      input.max = '600';
      input.value = String((settings.trim && settings.trim[key]) || 0);
      input.dataset.trimField = key;
      input.addEventListener('change', () => {
        let value = Number(input.value);
        if (!Number.isFinite(value)) value = 0;
        value = Math.min(600, Math.max(0, value));
        input.value = String(value);
        settings.trim = { ...(settings.trim || {}), [key]: value };
        saveSettings();
      });
      field.append(labelEl, input);
      trimSection.appendChild(field);
    }
    const trimNote = document.createElement('div');
    trimNote.className = 'rgp-extra-note';
    trimNote.textContent = 'End 0 = use the GIF max seconds from the start point.';
    trimSection.appendChild(trimNote);
    container.appendChild(trimSection);

    const playerSection = document.createElement('div');
    playerSection.className = 'rgp-extra';
    playerSection.dataset.rgpExtra = 'playerTweaks';
    const playerTitle = document.createElement('div');
    playerTitle.className = 'rgp-extra-title';
    playerTitle.textContent = 'Player tweaks';
    playerSection.appendChild(playerTitle);
    const speedField = document.createElement('div');
    speedField.className = 'rgp-extra-field';
    const speedLabel = document.createElement('label');
    speedLabel.textContent = 'Playback speed';
    const speedSelect = document.createElement('select');
    speedSelect.id = 'rgp-speed-select';
    for (const speed of [0.5, 0.75, 1, 1.25, 1.5, 2]) {
      const option = document.createElement('option');
      option.value = String(speed);
      option.textContent = `${speed}x`;
      option.selected = Number(settings.playbackSpeed || 1) === speed;
      speedSelect.appendChild(option);
    }
    speedSelect.addEventListener('change', () => {
      settings.playbackSpeed = Number(speedSelect.value) || 1;
      saveSettings();
      sweepPlayerTweaks();
    });
    speedField.append(speedLabel, speedSelect);
    playerSection.appendChild(speedField);
    const hdField = document.createElement('label');
    hdField.className = 'rgp-extra-field';
    const hdCheckbox = document.createElement('input');
    hdCheckbox.type = 'checkbox';
    hdCheckbox.id = 'rgp-hd-checkbox';
    hdCheckbox.checked = settings.hdPlayback !== false;
    hdCheckbox.addEventListener('change', () => {
      settings.hdPlayback = hdCheckbox.checked;
      saveSettings();
      sweepPlayerTweaks();
    });
    const hdText = document.createElement('span');
    hdText.textContent = 'Force HD (direct MP4 source)';
    hdField.append(hdCheckbox, hdText);
    playerSection.appendChild(hdField);
    const playerNote = document.createElement('div');
    playerNote.className = 'rgp-extra-note';
    playerNote.textContent = 'HD swaps the active video source from the site blob to the original MP4.';
    playerSection.appendChild(playerNote);
    container.appendChild(playerSection);

    const layoutSection = document.createElement('div');
    layoutSection.className = 'rgp-extra';
    layoutSection.dataset.rgpExtra = 'layoutModes';
    const layoutTitle = document.createElement('div');
    layoutTitle.className = 'rgp-extra-title';
    layoutTitle.textContent = 'Layout mode';
    const layoutSelect = document.createElement('select');
    layoutSelect.id = 'rgp-layout-select';
    for (const [value, label] of [
      ['default', 'Default'],
      ['theater', 'Theater (wider centered feed)'],
      ['clean', 'Clean (hide top nav and footer)'],
      ['theater-clean', 'Theater + clean'],
    ]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      option.selected = (settings.layoutMode || 'default') === value;
      layoutSelect.appendChild(option);
    }
    layoutSelect.addEventListener('change', () => {
      settings.layoutMode = layoutSelect.value;
      saveSettings();
      applyLayout();
    });
    layoutSection.append(layoutTitle, layoutSelect);
    container.appendChild(layoutSection);
  }

  function buildPanel() {
    if (document.getElementById('rgp-launch')) return;
    addPanelStyle();

    const launch = document.createElement('button');
    launch.id = 'rgp-launch';
    launch.type = 'button';
    launch.textContent = 'R+';
    launch.title = 'RedGifs Plus - control panel';

    const panel = document.createElement('div');
    panel.id = 'rgp-panel';
    panel.hidden = true;

    const head = document.createElement('div');
    head.className = 'rgp-head';
    const title = document.createElement('span');
    title.className = 'rgp-title';
    title.textContent = 'RedGifs Plus';
    const close = document.createElement('button');
    close.className = 'rgp-close';
    close.type = 'button';
    close.textContent = '\u00d7';
    close.title = 'Close';
    head.append(title, close);

    const note = document.createElement('div');
    note.className = 'rgp-note';
    note.textContent = 'Enable the features you want. Saved automatically.';

    const list = document.createElement('div');
    list.id = 'rgp-list';

    for (const feature of FEATURES) {
      const row = document.createElement('label');
      row.className = 'rgp-row';

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = !!settings[feature.id];
      checkbox.dataset.feature = feature.id;

      const text = document.createElement('div');
      const name = document.createElement('div');
      name.className = 'rgp-name';
      name.textContent = feature.name;
      const desc = document.createElement('div');
      desc.className = 'rgp-desc';
      desc.textContent = feature.desc;
      text.append(name, desc);

      checkbox.addEventListener('change', () => {
        settings[feature.id] = checkbox.checked;
        saveSettings();
        applyFeature(feature.id);
        updateExtrasVisibility();
      });

      row.append(checkbox, text);
      list.appendChild(row);
    }

    const extras = document.createElement('div');
    extras.id = 'rgp-extras';
    buildExtras(extras);

    const footer = document.createElement('div');
    footer.className = 'rgp-footer';
    const reset = document.createElement('button');
    reset.className = 'rgp-reset';
    reset.type = 'button';
    reset.textContent = 'Restore defaults';
    reset.addEventListener('click', () => {
      for (const feature of FEATURES) {
        settings[feature.id] = true;
        applyFeature(feature.id);
      }
      saveSettings();
      for (const checkbox of list.querySelectorAll('input')) checkbox.checked = true;
      updateExtrasVisibility();
    });
    footer.appendChild(reset);

    panel.append(head, note, list, extras, footer);
    document.body.appendChild(launch);
    document.body.appendChild(panel);
    updateExtrasVisibility();

    launch.addEventListener('click', () => {
      panel.hidden = !panel.hidden;
    });
    close.addEventListener('click', () => {
      panel.hidden = true;
    });
  }

  // ------------------------------------------------------------------
  // Init
  // ------------------------------------------------------------------
  function init() {
    buildPanel();
    if (settings.autoplay) startAutoplay();
    if (settings.download) startDownloads();
    if (settings.hideAds) applyHideAds();
    if (settings.copyUrl) startCopy();
    if (settings.tagBlocklist) startBlocklist();
    if (settings.keywordFilter) startKeywordFilter();
    if (settings.markViewed) startViewed();
    if (settings.localFavorites) startFavorites();
    if (settings.autoAdvance) startAutoAdvance();
    if (settings.pauseInactive) startPauseInactive();
    if (settings.playerTweaks) startPlayerTweaks();
    applyLayout();
    restoreLastPosition();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
