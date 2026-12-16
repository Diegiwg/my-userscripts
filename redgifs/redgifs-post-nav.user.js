// ==UserScript==
// @name         RedGifs — Navegação de posts com ↑/↓
// @namespace    https://github.com/Diegiwg/my-userscripts
// @version      0.1.0
// @description  No feed inicial da RedGifs, ↑/↓ movem entre posts (For You / Trending) e centralizam o selecionado, em vez de rolar a página.
// @author       Diegiwg
// @match        https://www.redgifs.com/*
// @match        https://redgifs.com/*
// @icon         https://www.redgifs.com/favicon-32x32.png
// @license      MIT
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(() => {
  'use strict';

  const CONFIG = {
    feedSelector: '.previewFeed',
    cardSelector: '[data-feed-item-id]',
    highlightClass: 'rgpn-selected',
    loadTimeoutMs: 4000,
    wrapWhenNoMore: true,
  };

  const state = { selectedId: null, loading: false };
  let styleAdded = false;

  function addStyle() {
    if (styleAdded) return;
    styleAdded = true;
    const style = document.createElement('style');
    style.id = 'rgpn-style';
    style.textContent = `
      .${CONFIG.highlightClass} {
        outline: 3px solid #ebfa63 !important;
        outline-offset: -3px;
        box-shadow: 0 0 0 1px #161617, 0 0 18px rgba(235, 250, 99, .45) !important;
        border-radius: 8px;
      }
    `;
    document.head.appendChild(style);
  }

  function isVisible(el) {
    try {
      if (typeof el.checkVisibility === 'function' && !el.checkVisibility()) return false;
    } catch (_) { /* browsers sem checkVisibility */ }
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

  function clearHighlight() {
    for (const el of document.querySelectorAll('.' + CONFIG.highlightClass)) {
      el.classList.remove(CONFIG.highlightClass);
      el.removeAttribute('data-rgpn-selected');
    }
  }

  function select(card) {
    if (!card || !card.isConnected) return;
    clearHighlight();
    card.classList.add(CONFIG.highlightClass);
    card.setAttribute('data-rgpn-selected', '');
    state.selectedId = card.dataset.feedItemId || null;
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

  // Ao passar do último card carregado, empurra o feed até o fim para disparar
  // o carregamento infinito do site e aguarda aparecerem cards novos.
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
    if (state.loading) return;
    addStyle();
    const cards = sortedCards();
    if (!cards.length) return;

    let index = state.selectedId
      ? cards.findIndex(c => c.dataset.feedItemId === state.selectedId)
      : -1;

    if (index === -1) {
      // Primeira tecla (ou troca de aba): começa do post que está no centro.
      const seed = centeredCard(cards);
      index = seed ? cards.indexOf(seed) : (direction > 0 ? -1 : 0);
    }

    const next = index + direction;
    if (next >= cards.length) {
      state.loading = true;
      loadMore(cards).then(fresh => {
        state.loading = false;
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

  // O site registra seu handler de ↑/↓ em window (fase bubble) e dá scroll no
  // .previewFeed. Capturamos antes, em fase capture, e impedimos que ele rode.
  window.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (isEditable(event.target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    move(event.key === 'ArrowDown' ? 1 : -1);
  }, { capture: true });
})();
