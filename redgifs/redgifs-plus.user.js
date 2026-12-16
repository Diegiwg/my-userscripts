// ==UserScript==
// @name         RedGifs Plus
// @namespace    https://github.com/Diegiwg/my-userscripts
// @version      0.3.1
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
    storageKey: 'rg-plus-settings-v1',
  };

  // Feature registry. To add a new feature: register it here, implement the
  // logic, and handle its id in applyFeature(). The panel is generated from
  // this list automatically.
  const FEATURES = [
    { id: 'navigation', name: 'Arrow-key navigation', desc: 'Up/Down move between posts and center the selected one' },
    { id: 'autoplay', name: 'Autoplay + loop', desc: 'Videos start by themselves and loop, without clicking' },
  ];

  function loadSettings() {
    const defaults = Object.fromEntries(FEATURES.map(f => [f.id, true]));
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
    try {
      card.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    } catch (_) {
      card.scrollIntoView({ block: 'center' });
    }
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

  // The site registers its own Up/Down handler on window (bubble phase) and
  // scrolls the feed. We capture first and stop that handler from running.
  window.addEventListener('keydown', event => {
    if (!settings.navigation) return;
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (isEditable(event.target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    move(event.key === 'ArrowDown' ? 1 : -1);
  }, { capture: true });

  // ------------------------------------------------------------------
  // Autoplay + loop
  // ------------------------------------------------------------------
  let autoplayTimer = null;
  let autoplayObserver = null;

  function patchVideo(video) {
    if (video.dataset && video.dataset.rgAutoplay === '1') return;
    if (video.dataset) video.dataset.rgAutoplay = '1';

    video.loop = true;
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.autoplay = true;
    video.setAttribute('loop', '');
    video.setAttribute('muted', '');
    video.setAttribute('playsinline', '');
    video.setAttribute('autoplay', '');
  }

  function tryPlay(video) {
    // RedGifs' player can have a 0x0 rect (CSS) even while active, so viewport
    // visibility is not a valid criterion here - only the paused state is.
    if (!video.isConnected || !video.paused) return;
    try {
      const result = video.play();
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch (_) { /* autoplay blocked for now; the next sweep will retry */ }
  }

  function sweepVideos() {
    for (const video of document.querySelectorAll('video')) {
      patchVideo(video);
      tryPlay(video);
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

  function applyFeature(id) {
    if (id === 'autoplay') {
      if (settings.autoplay) startAutoplay();
      else stopAutoplay();
    }
    // Navigation is read directly in the keydown handler, no side effect here.
  }

  // ------------------------------------------------------------------
  // Control panel
  // ------------------------------------------------------------------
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
      });

      row.append(checkbox, text);
      list.appendChild(row);
    }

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
    });
    footer.appendChild(reset);

    panel.append(head, note, list, footer);
    document.body.appendChild(launch);
    document.body.appendChild(panel);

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
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
