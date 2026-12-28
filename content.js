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

  const NON_LATIN_SCRIPTS = [
    ['Arabic', /\p{Script=Arabic}/gu],
    ['Hebrew', /\p{Script=Hebrew}/gu],
    ['Cyrillic', /\p{Script=Cyrillic}/gu],
    ['Greek', /\p{Script=Greek}/gu],
    ['Hangul', /\p{Script=Hangul}/gu],
    ['Devanagari', /\p{Script=Devanagari}/gu],
    ['Thai', /\p{Script=Thai}/gu],
    ['Bengali', /\p{Script=Bengali}/gu],
    ['Tamil', /\p{Script=Tamil}/gu],
    ['Telugu', /\p{Script=Telugu}/gu],
    ['Georgian', /\p{Script=Georgian}/gu],
    ['Armenian', /\p{Script=Armenian}/gu],
    ['CJK', /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu]
  ];

  const LATIN_LANG_PROFILES = {
    en: {
      diacritics: null,
      words: new Set([
        'the', 'is', 'are', 'was', 'were', 'how', 'why', 'what', 'when', 'where',
        'who', 'which', 'this', 'that', 'these', 'those', 'with', 'from', 'for',
        'you', 'your', 'my', 'our', 'we', 'they', 'their', 'not', 'but', 'and',
        'of', 'to', 'out', 'into', 'about', 'after', 'before', 'without', 'through',
        'during', 'between', 'under', 'over', 'again', 'should', 'would', 'could',
        'will', 'can', 'just', 'only', 'also', 'than', 'then', 'does', 'did',
        'has', 'have', 'had', 'been', 'because', 'made', 'full', 'new', 'work',
        'works', 'learn', 'explained', 'every', 'first', 'best', 'real', 'using'
      ])
    },
    es: {
      diacritics: /[¿¡ñ]/i,
      words: new Set([
        'el', 'la', 'los', 'las', 'un', 'una', 'de', 'del', 'que', 'en', 'por', 'para',
        'con', 'como', 'cómo', 'qué', 'porqué', 'porque', 'funciona', 'todo', 'esta',
        'este', 'más', 'pero', 'sin', 'sobre', 'hacer', 'está', 'son'
      ])
    },
    fr: {
      diacritics: /[œæçêëîïùû]/i,
      words: new Set([
        'le', 'la', 'les', 'un', 'une', 'des', 'de', 'du', 'que', 'qui', 'pour', 'avec',
        'dans', 'sur', 'pas', 'est', 'sont', 'comment', 'pourquoi', 'mais', 'tout',
        'plus', 'sans', 'ce', 'cette', 'ces', 'mon', 'ton', 'son', 'vous', 'nous'
      ])
    },
    de: {
      diacritics: /[ßäöü]/i,
      words: new Set([
        'der', 'die', 'das', 'ein', 'eine', 'und', 'oder', 'nicht', 'mit', 'für', 'von',
        'auf', 'wie', 'warum', 'was', 'ist', 'sind', 'ich', 'du', 'wir', 'sie', 'uber',
        'über', 'aber', 'mein', 'dein', 'ohne', 'nach', 'bei', 'aus', 'dass'
      ])
    },
    tr: {
      diacritics: /[ğĞıİşŞ]/,
      words: new Set([
        'bir', 've', 'bu', 'için', 'ile', 'nasıl', 'neden', 'ne', 'ama', 'çok', 'daha',
        'en', 'gibi', 'olarak', 'kadar', 'var', 'yok', 'ben', 'sen', 'biz', 'siz', 'yeni',
        'tüm', 'olan', 'değil', 'mi', 'mı', 'mu', 'mü', 'şöyle', 'böyle'
      ])
    },
    pt: {
      diacritics: /[ãõçêáéíóú]/i,
      words: new Set([
        'o', 'os', 'as', 'um', 'uma', 'de', 'do', 'da', 'dos', 'das', 'que', 'em', 'por',
        'para', 'com', 'como', 'porque', 'não', 'mais', 'mas', 'sem', 'sobre', 'você',
        'seu', 'sua', 'esse', 'essa', 'isso', 'é', 'são', 'está'
      ])
    },
    it: {
      diacritics: /[àèéìòù]/i,
      words: new Set([
        'il', 'lo', 'la', 'gli', 'le', 'un', 'una', 'di', 'del', 'della', 'che', 'per',
        'con', 'come', 'perché', 'non', 'più', 'ma', 'senza', 'sono', 'è', 'questa',
        'questo', 'tutto', 'nel', 'nella', 'suo', 'mia', 'tuo'
      ])
    }
  };

  function countMatches(str, regex) {
    regex.lastIndex = 0;
    const matches = str.match(regex);
    return matches ? matches.length : 0;
  }

  function tokenizeWords(str) {
    return (str || '')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 2);
  }

  function tokenSimilarity(a, b) {
    const setA = new Set(tokenizeWords(a));
    const setB = new Set(tokenizeWords(b));
    if (setA.size === 0 || setB.size === 0) return 0;
    let shared = 0;
    for (const w of setA) {
      if (setB.has(w)) shared++;
    }
    return shared / Math.min(setA.size, setB.size);
  }

  function scoreLatinLang(text, profile) {
    const words = tokenizeWords(text);
    let wordHits = 0;
    for (const w of words) {
      if (profile.words.has(w)) wordHits++;
    }
    const hasDiacritic = profile.diacritics ? profile.diacritics.test(text) : false;
    return { wordHits, hasDiacritic };
  }

  function hasDifferentScript(a, b) {
    for (const [, regex] of NON_LATIN_SCRIPTS) {
      const ca = countMatches(a, regex);
      const cb = countMatches(b, regex);
      if (ca >= 2 && cb === 0) return true;
      if (cb >= 2 && ca === 0) return true;
      if (ca >= 5 && cb < ca * 0.15) return true;
      if (cb >= 5 && ca < cb * 0.15) return true;
    }
    return false;
  }

  function hasDifferentLatinLanguage(orig, cand) {
    const scoresOrig = {};
    const scoresCand = {};
    for (const [lang, profile] of Object.entries(LATIN_LANG_PROFILES)) {
      scoresOrig[lang] = scoreLatinLang(orig, profile);
      scoresCand[lang] = scoreLatinLang(cand, profile);
    }

    const strong = (s, lang) => {
      if (lang === 'en') return s.wordHits >= 2;
      return s.wordHits >= 2 || (s.hasDiacritic && s.wordHits >= 1);
    };
    const absent = (s, lang) => {
      if (lang === 'en') return s.wordHits === 0;
      return s.wordHits === 0 && !s.hasDiacritic;
    };

    for (const langA of Object.keys(LATIN_LANG_PROFILES)) {
      if (strong(scoresOrig[langA], langA) && absent(scoresCand[langA], langA)) {
        for (const langB of Object.keys(LATIN_LANG_PROFILES)) {
          if (langB !== langA && strong(scoresCand[langB], langB) && absent(scoresOrig[langB], langB)) {
            return true;
          }
        }
      }
      if (strong(scoresCand[langA], langA) && absent(scoresOrig[langA], langA)) {
        for (const langB of Object.keys(LATIN_LANG_PROFILES)) {
          if (langB !== langA && strong(scoresOrig[langB], langB) && absent(scoresCand[langB], langB)) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /**
   * Returns true if `candidateTitle` appears to be in a different language than `originalTitle`.
   * Conservative for Latin-vs-Latin so legitimate DeArrow rewrites in the same language are kept.
   */
  function isLikelyDifferentLanguage(originalTitle, candidateTitle, ytTranslatedHint = '') {
    const orig = normalizeText(originalTitle);
    const cand = normalizeText(candidateTitle);
    if (!orig || !cand || orig === cand) return false;

    if (hasDifferentScript(orig, cand)) return true;
    if (hasDifferentLatinLanguage(orig, cand)) return true;

    // If YouTube's own title was already detected as translated and DeArrow just formatted a copy of it
    const hint = normalizeText(ytTranslatedHint);
    if (hint && hint !== orig) {
      const hintTranslated = hasDifferentScript(orig, hint) || hasDifferentLatinLanguage(orig, hint);
      if (hintTranslated && tokenSimilarity(cand, hint) >= 0.5) {
        return true;
      }
    }

    return false;
  }

  function isElHidden(el) {
    if (!el) return true;
    if (el.style && el.style.display === 'none') return true;
    if (el.isConnected) {
      try {
        return getComputedStyle(el).display === 'none';
      } catch {
        return false;
      }
    }
    return false;
  }

  function findTitleSpans(container) {
    if (!container) return { origEl: null, cbEl: null };
    const candidates = container.querySelectorAll(
      'span.yt-core-attributed-string, span.ytAttributedStringHost, [role="text"]'
    );
    let origEl = null;
    let cbEl = null;

    for (const el of candidates) {
      if (el.closest('button')) continue;
      if (el.classList.contains('cbCustomTitle')) {
        if (!cbEl) cbEl = el;
      } else if (!origEl) {
        origEl = el;
      }
    }
    return { origEl, cbEl };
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

      const { origEl, cbEl } = findTitleSpans(titleContainer);
      const fallbackTextEl =
        titleContainer.tagName === 'H3'
          ? titleContainer.querySelector('a, span:not(.cbCustomTitle)') || titleContainer
          : titleContainer;
      const resolvedOrigEl = origEl || (cbEl ? null : fallbackTextEl);
      const primaryEl = resolvedOrigEl || cbEl || fallbackTextEl;

      return {
        videoId,
        isShort: isShortsHref(href),
        cardEl: card,
        origEl: resolvedOrigEl,
        cbEl,
        textEl: primaryEl,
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

    const { origEl: spanOrig, cbEl: spanCb } = findTitleSpans(titleCandidate);
    const ytFmtOrig = titleCandidate.querySelector('yt-formatted-string:not(.cbCustomTitle)');
    const ytFmtCb = titleCandidate.querySelector('yt-formatted-string.cbCustomTitle');
    const resolvedCbEl = ytFmtCb || spanCb || null;
    const resolvedOrigEl = ytFmtOrig || spanOrig || (resolvedCbEl ? null : titleCandidate);

    return {
      videoId,
      isShort: isShortsHref(href),
      cardEl: card,
      origEl: resolvedOrigEl,
      cbEl: resolvedCbEl,
      textEl: resolvedOrigEl || resolvedCbEl || titleCandidate,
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

    const h1 =
      document.querySelector('ytd-watch-metadata #title h1') ||
      document.querySelector('#above-the-fold #title h1') ||
      document.querySelector('ytd-video-primary-info-renderer h1');
    const origEl =
      (h1 && h1.querySelector('yt-formatted-string:not(.cbCustomTitle)')) ||
      document.querySelector('h2.slim-video-information-title .yt-core-attributed-string:not(.cbCustomTitle)');
    const cbEl = h1 ? h1.querySelector('.cbCustomTitle') : null;
    const textEl = origEl || cbEl;

    if (!textEl) return null;

    return {
      videoId,
      isShort: false,
      isWatchMain: true,
      cardEl: watchMeta || textEl.closest('ytd-video-primary-info-renderer') || document.body,
      origEl,
      cbEl,
      textEl,
      linkEl: null,
      subAnchorEl: h1 || textEl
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

  function syncSpanBaseline(el, videoId) {
    if (!el) return { ready: false, baseline: '' };

    const prevVideoId = el.dataset.ytOrigId;
    const prevPendingId = el.dataset.ytOrigPendingId;
    const currentText = el.textContent || '';
    const normCurrent = normalizeText(currentText);

    if ((prevVideoId && prevVideoId !== videoId) || (prevPendingId && prevPendingId !== videoId)) {
      const staleCandidates = [
        el.dataset.ytOrigTranslated,
        el.dataset.ytOrigApplied,
        el.dataset.ytOrigStale
      ]
        .filter(Boolean)
        .map(normalizeText);

      delete el.dataset.ytOrigId;
      delete el.dataset.ytOrigPendingId;
      delete el.dataset.ytOrigTranslated;
      delete el.dataset.ytOrigApplied;
      delete el.dataset.ytOrigStale;
      delete el.dataset.ytOrigDecision;

      if (normCurrent && staleCandidates.includes(normCurrent)) {
        el.dataset.ytOrigStale = normCurrent;
      }
    }

    if (!el.dataset.ytOrigId) {
      if (!normCurrent || normCurrent === el.dataset.ytOrigStale) {
        el.dataset.ytOrigPendingId = videoId;
        return { ready: false, baseline: '' };
      }
      delete el.dataset.ytOrigPendingId;
      delete el.dataset.ytOrigStale;
      el.dataset.ytOrigId = videoId;
      el.dataset.ytOrigTranslated = currentText;
    } else {
      const normApplied = normalizeText(el.dataset.ytOrigApplied);
      const normTranslated = normalizeText(el.dataset.ytOrigTranslated);
      if (normCurrent && normCurrent !== normApplied && normCurrent !== normTranslated) {
        el.dataset.ytOrigTranslated = currentText;
        delete el.dataset.ytOrigApplied;
        delete el.dataset.ytOrigDecision;
      }
    }

    return { ready: true, baseline: el.dataset.ytOrigTranslated || '' };
  }

  function restoreSpanBaseline(el) {
    if (!el) return;
    const baseline = el.dataset.ytOrigTranslated;
    if (baseline && el.textContent !== baseline) {
      el.textContent = baseline;
    }
    if (baseline && el.hasAttribute('title') && el.dataset.ytOrigApplied) {
      el.setAttribute('title', baseline);
    }
    delete el.dataset.ytOrigApplied;
    delete el.dataset.ytOrigDecision;
  }

  function applyTitleToSpan(el, originalTitle) {
    if (!el) return;
    if (el.textContent !== originalTitle) {
      el.textContent = originalTitle;
    }
    if (el.hasAttribute('is-empty')) {
      el.removeAttribute('is-empty');
    }
    el.dataset.ytOrigApplied = originalTitle;
    if (el.hasAttribute('title')) {
      el.setAttribute('title', originalTitle);
    }
  }

  /**
   * Keeps track of original translated title per element, handles YouTube DOM recycling,
   * and coexists with DeArrow (preserving DeArrow titles in the original language while
   * restoring the original title whenever the visible text is in a different language).
   */
  function syncElementState(target) {
    const { videoId, subAnchorEl, cardEl, isShort, isWatchMain } = target;
    const origEl = target.origEl !== undefined ? target.origEl : target.textEl;
    const cbEl = target.cbEl || null;
    const keyEl = origEl || cbEl || target.textEl;
    if (!keyEl) return;

    trackedTargets.set(keyEl, target);

    const prevKeyVideoId = keyEl.dataset.ytOrigId || keyEl.dataset.ytOrigPendingId;
    if (prevKeyVideoId && prevKeyVideoId !== videoId) {
      removeDualSub(subAnchorEl, cardEl);
    } else {
      removeDualSub(subAnchorEl, cardEl, videoId);
    }

    const origState = syncSpanBaseline(origEl, videoId);
    const cbState = syncSpanBaseline(cbEl, videoId);

    if (!settings.enabled || (isShort && !settings.includeShorts)) {
      restoreElementToTranslated(target);
      return;
    }

    const cachedOriginal = titleCache.get(videoId);
    if (!cachedOriginal) {
      queueVideoId(videoId);
      return;
    }

    // Check if DeArrow's custom title span is currently visible
    const cbVisible = Boolean(cbEl && !isElHidden(cbEl));

    if (cbVisible) {
      // Always keep YouTube's hidden underlying span in original language so DeArrow's
      // "Show Original Details" button reveals the true original title.
      if (origEl && origEl !== cbEl) {
        if (!origEl.dataset.ytOrigApplied) {
          origEl.dataset.ytOrigDecision = 'hidden-prefill';
        }
        applyTitleToSpan(origEl, cachedOriginal);
      }

      if (!cbState.ready) {
        cbEl.dataset.ytOrigDecision = 'pending';
        return;
      }

      const normOrig = normalizeText(cachedOriginal);
      const normCb = normalizeText(cbState.baseline);
      const shouldOverrideCb = isLikelyDifferentLanguage(
        cachedOriginal,
        cbState.baseline,
        origState.baseline
      );

      if (shouldOverrideCb) {
        cbEl.dataset.ytOrigDecision = 'override';
        applyOriginalTitle({ ...target, textEl: cbEl }, cachedOriginal);
        if (isWatchMain) {
          updateDocumentTitle(cachedOriginal);
        }
      } else {
        // Same language as original: keep DeArrow's anti-clickbait title intact!
        cbEl.dataset.ytOrigDecision = 'keep';
        if (cbEl.dataset.ytOrigApplied) {
          restoreSpanBaseline(cbEl);
        }
        if (normCb && subAnchorEl && subAnchorEl !== cbEl && subAnchorEl.hasAttribute('title')) {
          subAnchorEl.setAttribute('title', normCb);
        }
        if (target.linkEl && target.linkEl !== cbEl && normCb) {
          if (target.linkEl.hasAttribute('title')) {
            target.linkEl.setAttribute('title', normCb);
          }
          if (target.linkEl.hasAttribute('aria-label')) {
            target.linkEl.setAttribute('aria-label', normCb);
          }
        }
        removeDualSub(subAnchorEl, cardEl);
        if (isWatchMain && normCb) {
          updateDocumentTitle(normCb);
        }
      }
      return;
    }

    // No visible DeArrow custom title: apply original title to YouTube's title span
    if (origEl) {
      delete origEl.dataset.ytOrigDecision;
      if (!origState.ready) {
        applyTitleToSpan(origEl, cachedOriginal);
        if (isWatchMain) {
          updateDocumentTitle(cachedOriginal);
        }
        return;
      }
      applyOriginalTitle({ ...target, textEl: origEl }, cachedOriginal);
      if (isWatchMain) {
        updateDocumentTitle(cachedOriginal);
      }
    }
  }

  function applyOriginalTitle(target, originalTitle) {
    const { videoId, textEl, linkEl, subAnchorEl, cardEl } = target;
    const translatedBaseline = textEl.dataset.ytOrigTranslated || '';

    applyTitleToSpan(textEl, originalTitle);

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
    const { linkEl, subAnchorEl, cardEl, isWatchMain } = target;
    const origEl = target.origEl !== undefined ? target.origEl : target.textEl;
    const cbEl = target.cbEl || null;

    restoreSpanBaseline(origEl);
    restoreSpanBaseline(cbEl);

    const activeEl = cbEl && !isElHidden(cbEl) ? cbEl : origEl;
    const translated = activeEl && activeEl.dataset ? activeEl.dataset.ytOrigTranslated : '';

    if (translated) {
      if (subAnchorEl && subAnchorEl !== activeEl && subAnchorEl.hasAttribute('title')) {
        subAnchorEl.setAttribute('title', translated);
      }
      if (linkEl && linkEl !== activeEl && linkEl.hasAttribute('title')) {
        linkEl.setAttribute('title', translated);
      }
      if (linkEl && linkEl !== activeEl && linkEl.hasAttribute('aria-label')) {
        linkEl.setAttribute('aria-label', translated);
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
      scanPage();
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
        const origEl = target.origEl !== undefined ? target.origEl : target.textEl;
        const cbEl = target.cbEl || null;
        let needsSync = false;

        if (cbEl && !isElHidden(cbEl)) {
          const decision = cbEl.dataset.ytOrigDecision;
          const cbApplied = cbEl.dataset.ytOrigApplied;
          needsSync =
            cbEl.dataset.ytOrigId !== target.videoId ||
            !decision ||
            decision === 'pending' ||
            (decision === 'override' && cbEl.textContent !== cbApplied) ||
            (origEl && origEl.dataset.ytOrigId !== target.videoId);
        } else if (origEl) {
          const applied = origEl.dataset.ytOrigApplied;
          needsSync =
            origEl.dataset.ytOrigId !== target.videoId ||
            origEl.dataset.ytOrigDecision === 'hidden-prefill' ||
            !applied ||
            origEl.textContent !== applied;
        }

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
        if (m.type === 'attributes' && m.attributeName === 'style') {
          const targetEl = m.target;
          if (
            targetEl instanceof Element &&
            (targetEl.classList.contains('cbCustomTitle') ||
              targetEl.matches('span.yt-core-attributed-string, span.ytAttributedStringHost, yt-formatted-string')) &&
            targetEl.closest('h3, h1, #video-title')
          ) {
            shouldScan = true;
            break;
          }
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
      attributeFilter: ['href', 'video-id', 'is-active', 'hidden', 'selected', 'style'],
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
        if (target.origEl) {
          delete target.origEl.dataset.ytOrigApplied;
          delete target.origEl.dataset.ytOrigDecision;
        }
        if (target.cbEl) {
          delete target.cbEl.dataset.ytOrigApplied;
          delete target.cbEl.dataset.ytOrigDecision;
        }
        if (target.textEl) {
          delete target.textEl.dataset.ytOrigApplied;
          delete target.textEl.dataset.ytOrigDecision;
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
