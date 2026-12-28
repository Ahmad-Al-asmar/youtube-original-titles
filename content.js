(() => {
  'use strict';

  const DEFAULT_SETTINGS = {
    enabled: true,
    displayMode: 'original', // 'original' | 'dual'
    includeShorts: true,
    apiKey: ''
  };

  let settings = { ...DEFAULT_SETTINGS };
  let lastPageUrl = location.href;
  const titleCache = new Map(); // videoId -> string
  const trackedTargets = new Map(); // textEl -> target
  const restoredVideoIds = new Set(); // videoIds whose title differed from translated & got restored
  const retryCounts = new Map(); // videoId -> retry attempt count

  let pendingBatch = new Set();
  let batchTimer = null;
  let scanTimer = null;
  let scrollTimer = null;
  let safetySweepTimer = null;
  let intersectionObserver = null;
  let mutationObserver = null;

  const CARD_SELECTORS = [
    'ytd-rich-item-renderer',
    'ytd-rich-grid-media',
    'ytd-rich-grid-slim-media',
    'ytd-video-renderer',
    'ytd-compact-video-renderer',
    'ytd-grid-video-renderer',
    'ytd-playlist-video-renderer',
    'ytd-playlist-panel-video-renderer',
    'ytd-movie-renderer',
    'ytd-channel-video-player-renderer',
    'yt-lockup-view-model',
    'ytm-shorts-lockup-view-model',
    'ytm-shorts-lockup-view-model-v2',
    'ytd-reel-item-renderer'
  ].join(',');

  function normalizeText(str) {
    return (str || '').replace(/\s+/g, ' ').trim();
  }

  function extractVideoIdFromUrl(rawUrl) {
    if (!rawUrl) return null;
    try {
      const url = new URL(rawUrl, location.origin);
      const v = url.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;

      const shortsMatch = url.pathname.match(/^\/shorts\/([a-zA-Z0-9_-]{11})/);
      if (shortsMatch) return shortsMatch[1];

      const liveMatch = url.pathname.match(/^\/live\/([a-zA-Z0-9_-]{11})/);
      if (liveMatch) return liveMatch[1];

      const embedMatch = url.pathname.match(/^\/embed\/([a-zA-Z0-9_-]{11})/);
      if (embedMatch) return embedMatch[1];
    } catch {
      return null;
    }
    return null;
  }

  function isShortsHref(rawUrl) {
    if (!rawUrl) return false;
    try {
      const url = new URL(rawUrl, location.origin);
      return url.pathname.startsWith('/shorts/');
    } catch {
      return false;
    }
  }

  function getWatchPageVideoId() {
    if (location.pathname === '/watch') {
      return extractVideoIdFromUrl(location.href);
    }
    return null;
  }

  function getShortsPageVideoId() {
    if (location.pathname.startsWith('/shorts/')) {
      return extractVideoIdFromUrl(location.href);
    }
    return null;
  }

  function isNearViewport(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    const margin = 900;
    return rect.bottom >= -margin && rect.top <= window.innerHeight + margin;
  }

  function pickTitleSpan(container) {
    if (!container) return null;
    const candidates = container.querySelectorAll(
      'span.yt-core-attributed-string, span.ytAttributedStringHost, [role="text"]'
    );
    if (candidates.length === 0) return null;

    // Prefer visible elements and ignore DeArrow's hidden .cbCustomTitle clone
    let nonCbFallback = null;
    for (const el of candidates) {
      if (el.closest('button')) continue;
      const isCb = el.classList.contains('cbCustomTitle');
      const isHidden = el.style && el.style.display === 'none';
      if (!isCb && !isHidden) return el;
      if (!isCb && !nonCbFallback) nonCbFallback = el;
    }
    if (nonCbFallback) return nonCbFallback;

    for (const el of candidates) {
      if (!el.closest('button')) return el;
    }
    return null;
  }

  /**
   * Finds the leaf title text element and anchor inside a video card container.
   */
  function resolveCardTarget(card) {
    if (!card || !(card instanceof Element)) return null;

    // Skip outer wrapper if it delegates to a more specific inner card renderer
    if (
      card.tagName === 'YTD-RICH-ITEM-RENDERER' &&
      card.querySelector(
        'ytd-rich-grid-media, ytd-rich-grid-slim-media, yt-lockup-view-model, ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ytd-reel-item-renderer'
      )
    ) {
      return null;
    }

    if (
      card.tagName === 'YTD-RICH-GRID-MEDIA' &&
      card.querySelector('yt-lockup-view-model')
    ) {
      return null;
    }

    // 1. Newer YouTube yt-lockup-view-model (both standard and -wiz variants)
    if (card.tagName === 'YT-LOCKUP-VIEW-MODEL') {
      // Skip playlist / collection cards so we never replace a playlist title with a video title
      if (card.querySelector('yt-collections-stack, a[href^="/playlist"]')) {
        return null;
      }

      const titleLink =
        card.querySelector('a.yt-lockup-metadata-view-model__title[href]') ||
        card.querySelector('a.yt-lockup-metadata-view-model-wiz__title[href]') ||
        card.querySelector('a.ytLockupMetadataViewModelTitle[href]') ||
        card.querySelector('h3 a[href*="/watch"], h3 a[href*="/shorts/"], h3 a[href*="/live/"]') ||
        card.querySelector(
          '.yt-lockup-metadata-view-model__text-container a[href*="/watch"], .yt-lockup-metadata-view-model-wiz__text-container a[href*="/watch"], .ytLockupMetadataViewModelTextContainer a[href*="/watch"]'
        ) ||
        card.querySelector(
          'yt-lockup-metadata-view-model a[href*="/watch"], yt-lockup-metadata-view-model a[href*="/shorts/"], yt-lockup-metadata-view-model a[href*="/live/"]'
        );

      const fallbackLink =
        titleLink ||
        card.querySelector('a.yt-lockup-view-model__content-image[href], a.ytLockupViewModelContentImage[href]') ||
        card.querySelector('yt-thumbnail-view-model a[href*="/watch"], yt-thumbnail-view-model a[href*="/shorts/"]') ||
        card.querySelector('a[href*="/watch?v="], a[href*="/shorts/"], a[href*="/live/"]');

      if (!fallbackLink) return null;
      const href = fallbackLink.getAttribute('href');
      const videoId = extractVideoIdFromUrl(href);
      if (!videoId) return null;

      const titleContainer =
        titleLink ||
        card.querySelector(
          '.yt-lockup-metadata-view-model__title, .yt-lockup-metadata-view-model-wiz__title, .ytLockupMetadataViewModelTitle'
        ) ||
        card.querySelector('yt-lockup-metadata-view-model h3, h3');

      if (!titleContainer) return null;

      const textEl =
        pickTitleSpan(titleContainer) ||
        (titleContainer.tagName === 'H3'
          ? titleContainer.querySelector('a, span:not(.cbCustomTitle)') || titleContainer
          : titleContainer);

      return {
        videoId,
        isShort: isShortsHref(href),
        cardEl: card,
        textEl,
        linkEl: titleLink || fallbackLink,
        subAnchorEl: titleContainer.closest('h3') || titleContainer
      };
    }

    // 2. Shorts lockup / reel item
    if (
      card.tagName === 'YTM-SHORTS-LOCKUP-VIEW-MODEL' ||
      card.tagName === 'YTM-SHORTS-LOCKUP-VIEW-MODEL-V2' ||
      card.tagName === 'YTD-REEL-ITEM-RENDERER' ||
      card.tagName === 'YTD-RICH-GRID-SLIM-MEDIA'
    ) {
      const link = card.querySelector('a[href*="/shorts/"]');
      if (!link) return null;
      const href = link.getAttribute('href');
      const videoId = extractVideoIdFromUrl(href);
      if (!videoId) return null;

      const textEl =
        card.querySelector('.shortsLockupViewModelHostMetadataTitle span') ||
        card.querySelector('#video-title') ||
        card.querySelector('h3 span') ||
        link.querySelector('span.yt-core-attributed-string') ||
        link.querySelector('span');

      if (!textEl) return null;

      return {
        videoId,
        isShort: true,
        cardEl: card,
        textEl,
        linkEl: link,
        subAnchorEl: textEl.closest('h3') || textEl
      };
    }

    // 3. Classic Polymer card renderers
    const link =
      card.querySelector('a#video-title-link[href]') ||
      card.querySelector('a#video-title[href]') ||
      card.querySelector('a#thumbnail[href*="/watch"], a#thumbnail[href*="/shorts/"], a#thumbnail[href*="/live/"]') ||
      card.querySelector('a[href*="/watch?v="], a[href*="/shorts/"], a[href*="/live/"]');

    if (!link) return null;
    const href = link.getAttribute('href');
    const videoId = extractVideoIdFromUrl(href);
    if (!videoId) return null;

    const titleCandidate =
      card.querySelector('yt-formatted-string#video-title') ||
      card.querySelector('#video-title') ||
      card.querySelector('span#video-title') ||
      card.querySelector('yt-formatted-string#title') ||
      card.querySelector('h3 yt-formatted-string') ||
      card.querySelector('h3 a');

    if (!titleCandidate) return null;

    const textEl =
      titleCandidate.querySelector('yt-formatted-string:not(.cbCustomTitle)') ||
      pickTitleSpan(titleCandidate) ||
      titleCandidate;

    return {
      videoId,
      isShort: isShortsHref(href),
      cardEl: card,
      textEl,
      linkEl: titleCandidate.tagName === 'A' ? titleCandidate : link,
      subAnchorEl: titleCandidate.closest('h3') || titleCandidate
    };
  }

  function resolveWatchTitleTarget() {
    const videoId = getWatchPageVideoId();
    if (!videoId) return null;

    const watchMeta = document.querySelector('ytd-watch-metadata');
    if (watchMeta) {
      const metaVideoId = watchMeta.getAttribute('video-id');
      if (metaVideoId && metaVideoId !== videoId) {
        return null;
      }
    }

    const textEl =
      document.querySelector('ytd-watch-metadata #title h1 yt-formatted-string:not(.cbCustomTitle)') ||
      document.querySelector('#above-the-fold #title h1 yt-formatted-string:not(.cbCustomTitle)') ||
      document.querySelector('ytd-video-primary-info-renderer h1 yt-formatted-string:not(.cbCustomTitle)') ||
      document.querySelector('h2.slim-video-information-title .yt-core-attributed-string:not(.cbCustomTitle)');

    if (!textEl) return null;

    return {
      videoId,
      isShort: false,
      isWatchMain: true,
      cardEl: watchMeta || textEl.closest('ytd-video-primary-info-renderer') || document.body,
      textEl,
      linkEl: null,
      subAnchorEl: textEl.closest('h1') || textEl
    };
  }

  function resolveActiveShortsTarget() {
    const videoId = getShortsPageVideoId();
    if (!videoId) return null;

    const textEl =
      document.querySelector('ytd-reel-video-renderer[is-active] h2.title yt-formatted-string') ||
      document.querySelector(
        'ytd-reel-video-renderer[is-active] .ytReelMetapanelViewModelMetapanelItem h2 span'
      );

    if (!textEl) return null;

    return {
      videoId,
      isShort: true,
      isWatchMain: false,
      cardEl: textEl.closest('ytd-reel-video-renderer') || null,
      textEl,
      linkEl: null,
      subAnchorEl: textEl.closest('h2') || textEl
    };
  }

  function removeDualSub(subAnchorEl, cardEl, keepVideoId = null) {
    const roots = new Set();
    if (subAnchorEl && subAnchorEl.parentElement) roots.add(subAnchorEl.parentElement);
    if (cardEl && cardEl !== document.body) roots.add(cardEl);

    for (const root of roots) {
      const subs = root.querySelectorAll('.yt-orig-translated-sub');
      for (const el of subs) {
        if (!keepVideoId || el.dataset.ytOrigSubId !== keepVideoId) {
          el.remove();
        }
      }
    }

    if (subAnchorEl && subAnchorEl.nextElementSibling) {
      const next = subAnchorEl.nextElementSibling;
      if (
        next.classList.contains('yt-orig-translated-sub') &&
        (!keepVideoId || next.dataset.ytOrigSubId !== keepVideoId)
      ) {
        next.remove();
      }
    }
  }

  function ensureDualSub(subAnchorEl, cardEl, videoId, translatedText) {
    if (!subAnchorEl || !subAnchorEl.parentElement) return;
    removeDualSub(subAnchorEl, cardEl, videoId);

    let subEl = subAnchorEl.nextElementSibling;
    if (!subEl || !subEl.classList.contains('yt-orig-translated-sub')) {
      subEl = document.createElement('div');
      subEl.className = 'yt-orig-translated-sub';
      subAnchorEl.insertAdjacentElement('afterend', subEl);
    }

    subEl.dataset.ytOrigSubId = videoId;

    let labelEl = subEl.querySelector('.yt-orig-sub-label');
    let textSpan = subEl.querySelector('.yt-orig-sub-text');
    if (!labelEl || !textSpan) {
      subEl.textContent = '';
      labelEl = document.createElement('span');
      labelEl.className = 'yt-orig-sub-label';
      let labelDir = 'ltr';
      let labelText = 'Translated:';
      try {
        labelDir = chrome.i18n.getMessage('@@bidi_dir') || 'ltr';
        labelText = chrome.i18n.getMessage('translatedPrefix') || 'Translated:';
      } catch {
        // Fallback if extension context invalidated
      }
      labelEl.setAttribute('dir', labelDir);
      labelEl.textContent = labelText;

      textSpan = document.createElement('span');
      textSpan.className = 'yt-orig-sub-text';
      textSpan.setAttribute('dir', 'auto');

      subEl.appendChild(labelEl);
      subEl.appendChild(document.createTextNode(' '));
      subEl.appendChild(textSpan);
    }

    if (textSpan.textContent !== translatedText) {
      textSpan.textContent = translatedText;
    }
  }

  /**
   * Keeps track of original translated title per element & handles YouTube DOM recycling.
   */
  function syncElementState(target) {
    const { videoId, textEl, subAnchorEl, cardEl, isShort, isWatchMain } = target;
    if (!textEl) return;

    trackedTargets.set(textEl, target);

    const prevVideoId = textEl.dataset.ytOrigId;
    const prevPendingId = textEl.dataset.ytOrigPendingId;
    const currentText = textEl.textContent || '';
    const normCurrent = normalizeText(currentText);

    // If YouTube recycled this DOM element for a different video, reset saved baseline
    if ((prevVideoId && prevVideoId !== videoId) || (prevPendingId && prevPendingId !== videoId)) {
      const staleCandidates = [
        textEl.dataset.ytOrigTranslated,
        textEl.dataset.ytOrigApplied,
        textEl.dataset.ytOrigStale
      ]
        .filter(Boolean)
        .map(normalizeText);

      delete textEl.dataset.ytOrigId;
      delete textEl.dataset.ytOrigPendingId;
      delete textEl.dataset.ytOrigTranslated;
      delete textEl.dataset.ytOrigApplied;
      delete textEl.dataset.ytOrigStale;
      removeDualSub(subAnchorEl, cardEl);

      if (normCurrent && staleCandidates.includes(normCurrent)) {
        textEl.dataset.ytOrigStale = normCurrent;
      }
    } else {
      // Remove any stray subtitle left over inside a recycled card wrapper
      removeDualSub(subAnchorEl, cardEl, videoId);
    }

    if (!settings.enabled || (isShort && !settings.includeShorts)) {
      restoreElementToTranslated(target);
      return;
    }

    const cachedOriginal = titleCache.get(videoId);

    if (!textEl.dataset.ytOrigId) {
      if (!normCurrent || normCurrent === textEl.dataset.ytOrigStale) {
        // Text not hydrated yet or still showing previous recycled video's title
        textEl.dataset.ytOrigPendingId = videoId;
        if (cachedOriginal) {
          applyOriginalTitle(target, cachedOriginal);
          if (isWatchMain) {
            updateDocumentTitle(cachedOriginal);
          }
        } else {
          queueVideoId(videoId);
        }
        return;
      }
      delete textEl.dataset.ytOrigPendingId;
      delete textEl.dataset.ytOrigStale;
      textEl.dataset.ytOrigId = videoId;
      textEl.dataset.ytOrigTranslated = currentText;
    } else {
      const normApplied = normalizeText(textEl.dataset.ytOrigApplied);
      const normTranslated = normalizeText(textEl.dataset.ytOrigTranslated);
      if (normCurrent && normCurrent !== normApplied && normCurrent !== normTranslated) {
        textEl.dataset.ytOrigTranslated = currentText;
        delete textEl.dataset.ytOrigApplied;
      }
    }

    if (cachedOriginal) {
      applyOriginalTitle(target, cachedOriginal);
      if (isWatchMain) {
        updateDocumentTitle(cachedOriginal);
      }
      return;
    }

    queueVideoId(videoId);
  }

  function applyOriginalTitle(target, originalTitle) {
    const { videoId, textEl, linkEl, subAnchorEl, cardEl } = target;
    const translatedBaseline = textEl.dataset.ytOrigTranslated || '';

    if (textEl.textContent !== originalTitle) {
      textEl.textContent = originalTitle;
    }
    if (textEl.hasAttribute('is-empty')) {
      textEl.removeAttribute('is-empty');
    }
    textEl.dataset.ytOrigApplied = originalTitle;

    if (textEl.hasAttribute('title')) {
      textEl.setAttribute('title', originalTitle);
    }
    if (subAnchorEl && subAnchorEl !== textEl && subAnchorEl.hasAttribute('title')) {
      subAnchorEl.setAttribute('title', originalTitle);
    }
    if (linkEl && linkEl !== textEl) {
      if (linkEl.hasAttribute('title')) {
        linkEl.setAttribute('title', originalTitle);
      }
      if (linkEl.hasAttribute('aria-label')) {
        linkEl.setAttribute('aria-label', originalTitle);
      }
    }

    const normOrig = normalizeText(originalTitle);
    const normTrans = normalizeText(translatedBaseline);
    const isDifferent = Boolean(normTrans) && normOrig !== normTrans;

    if (isDifferent) {
      restoredVideoIds.add(videoId);
    }

    if (settings.displayMode === 'dual' && isDifferent) {
      ensureDualSub(subAnchorEl, cardEl, videoId, normTrans);
    } else {
      removeDualSub(subAnchorEl, cardEl);
    }
  }

  function restoreElementToTranslated(target) {
    const { textEl, linkEl, subAnchorEl, cardEl, isWatchMain } = target;
    if (!textEl) return;

    const translated = textEl.dataset.ytOrigTranslated;
    if (translated && textEl.textContent !== translated) {
      textEl.textContent = translated;
    }
    delete textEl.dataset.ytOrigApplied;

    if (translated) {
      if (textEl.hasAttribute('title')) {
        textEl.setAttribute('title', translated);
      }
      if (linkEl && linkEl !== textEl && linkEl.hasAttribute('title')) {
        linkEl.setAttribute('title', translated);
      }
      if (isWatchMain) {
        updateDocumentTitle(translated);
      }
    }
    removeDualSub(subAnchorEl, cardEl);
  }

  function updateDocumentTitle(title) {
    if (!title) return;
    const desired = `${title} - YouTube`;
    if (document.title !== desired) {
      document.title = desired;
    }
  }

  function queueVideoId(videoId) {
    if (!videoId || titleCache.has(videoId)) return;
    pendingBatch.add(videoId);
    if (batchTimer) return;

    batchTimer = setTimeout(flushBatch, 35);
  }

  async function flushBatch() {
    batchTimer = null;
    if (pendingBatch.size === 0) return;

    const batch = Array.from(pendingBatch);
    pendingBatch.clear();

    try {
      const response = await chrome.runtime.sendMessage({
        type: 'GET_TITLES',
        videoIds: batch
      });

      if (!response || !response.ok || !response.titles) return;

      for (const [id, title] of Object.entries(response.titles)) {
        if (title) {
          titleCache.set(id, title);
          retryCounts.delete(id);
        }
      }

      // Schedule automatic retry for any missing IDs (e.g., transient 429)
      const missingFromBatch = batch.filter((id) => !titleCache.has(id));
      if (missingFromBatch.length > 0) {
        const retryable = missingFromBatch.filter((id) => {
          const attempts = retryCounts.get(id) || 0;
          if (attempts < 2) {
            retryCounts.set(id, attempts + 1);
            return true;
          }
          return false;
        });
        if (retryable.length > 0) {
          setTimeout(() => {
            for (const id of retryable) {
              queueVideoId(id);
            }
          }, 2500);
        }
      }

      reapplyVisibleElements();
    } catch {
      // Extension context may be invalidated on reload; safe to ignore
    }
  }

  function reapplyVisibleElements() {
    for (const [textEl, target] of trackedTargets.entries()) {
      if (!textEl || !textEl.isConnected) {
        trackedTargets.delete(textEl);
        continue;
      }
      syncElementState(target);
    }

    const watchTarget = resolveWatchTitleTarget();
    if (watchTarget) syncElementState(watchTarget);

    const shortsTarget = resolveActiveShortsTarget();
    if (shortsTarget) syncElementState(shortsTarget);
  }

  function observeCard(card) {
    if (!card) return;

    if (card.dataset.ytOrigObserved === '1') {
      const target = resolveCardTarget(card);
      if (target) {
        const applied = target.textEl.dataset.ytOrigApplied;
        const needsSync =
          target.textEl.dataset.ytOrigId !== target.videoId ||
          !applied ||
          target.textEl.textContent !== applied;
        if (needsSync && (titleCache.has(target.videoId) || isNearViewport(card))) {
          syncElementState(target);
        }
      }
      return;
    }

    card.dataset.ytOrigObserved = '1';
    if (intersectionObserver) {
      intersectionObserver.observe(card);
    }
    if (isNearViewport(card)) {
      const target = resolveCardTarget(card);
      if (target) syncElementState(target);
    }
  }

  function scanPage() {
    const watchTarget = resolveWatchTitleTarget();
    if (watchTarget) syncElementState(watchTarget);

    const shortsTarget = resolveActiveShortsTarget();
    if (shortsTarget) syncElementState(shortsTarget);

    const cards = document.querySelectorAll(CARD_SELECTORS);
    for (const card of cards) {
      observeCard(card);
    }
  }

  function scheduleScan(delay = 70) {
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanPage();
    }, delay);
  }

  function setupObservers() {
    intersectionObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const target = resolveCardTarget(entry.target);
          if (target) {
            syncElementState(target);
          }
        }
      },
      {
        rootMargin: '900px 0px'
      }
    );

    mutationObserver = new MutationObserver((mutations) => {
      let shouldScan = false;
      for (const m of mutations) {
        if (m.type === 'childList' && m.addedNodes.length > 0) {
          shouldScan = true;
          break;
        }
        if (
          m.type === 'attributes' &&
          (m.attributeName === 'href' ||
            m.attributeName === 'video-id' ||
            m.attributeName === 'is-active' ||
            m.attributeName === 'hidden' ||
            m.attributeName === 'selected')
        ) {
          shouldScan = true;
          break;
        }
        if (m.type === 'characterData') {
          const parentEl = m.target.parentElement;
          if (
            parentEl &&
            (parentEl.tagName === 'TITLE' ||
              parentEl.closest('[data-yt-orig-id], [data-yt-orig-pending-id], ytd-watch-metadata, ' + CARD_SELECTORS))
          ) {
            shouldScan = true;
            break;
          }
        }
      }
      if (shouldScan) {
        scheduleScan(70);
      }
    });

    mutationObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['href', 'video-id', 'is-active', 'hidden', 'selected'],
      characterData: true
    });

    window.addEventListener('yt-navigate-finish', () => {
      if (location.href !== lastPageUrl) {
        lastPageUrl = location.href;
        restoredVideoIds.clear();
      }
      scheduleScan(50);
      setTimeout(scanPage, 350);
      setTimeout(scanPage, 900);
    });

    window.addEventListener('yt-page-data-updated', () => {
      scheduleScan(40);
    });

    window.addEventListener(
      'scroll',
      () => {
        if (scrollTimer) clearTimeout(scrollTimer);
        scrollTimer = setTimeout(() => {
          scrollTimer = null;
          scanPage();
        }, 250);
      },
      { passive: true }
    );
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return false;

    if (message.type === 'SETTINGS_UPDATED') {
      settings = { ...DEFAULT_SETTINGS, ...(message.settings || {}) };
      reapplyVisibleElements();
      scanPage();
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'REAPPLY_ALL') {
      titleCache.clear();
      restoredVideoIds.clear();
      retryCounts.clear();
      for (const target of trackedTargets.values()) {
        if (target.textEl) {
          delete target.textEl.dataset.ytOrigApplied;
        }
        removeDualSub(target.subAnchorEl, target.cardEl);
      }
      scanPage();
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'GET_TAB_STATS') {
      sendResponse({
        ok: true,
        restoredCount: restoredVideoIds.size
      });
      return false;
    }

    return false;
  });

  async function init() {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
      if (res && res.ok && res.settings) {
        settings = { ...DEFAULT_SETTINGS, ...res.settings };
      }
    } catch {
      // Use defaults
    }

    setupObservers();
    scanPage();

    safetySweepTimer = setInterval(() => {
      if (!chrome?.runtime?.id) {
        clearInterval(safetySweepTimer);
        return;
      }
      scanPage();
    }, 1500);
  }

  init();
})();
