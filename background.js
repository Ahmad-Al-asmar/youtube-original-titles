const CACHE_STORAGE_KEY = 'ytOrigTitleCache_v3';
const SETTINGS_STORAGE_KEY = 'ytOrigSettings_v1';
const DNR_RULE_ID = 1001;

const POSITIVE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const NEGATIVE_TTL_MS = 5 * 60 * 1000; // 5 minutes (only for 404 / unavailable)
const MAX_CACHE_ENTRIES = 2500;
const MAX_CONCURRENT_FETCHES = 3;
const QUEUE_PACING_MS = 60;

const DEFAULT_SETTINGS = {
  enabled: true,
  displayMode: 'original', // 'original' | 'dual'
  includeShorts: true,
  apiKey: ''
};

let initialized = false;
let initPromise = null;
let cacheMap = new Map(); // videoId -> { title: string | null, ts: number }
let settings = { ...DEFAULT_SETTINGS };
let saveTimer = null;

const inFlight = new Map(); // videoId -> Promise<{ title: string | null, cacheable: boolean }>
const fetchQueue = [];
let activeFetches = 0;

/**
 * Ensures declarativeNetRequest strips Cookie and Accept-Language headers
 * ONLY for requests initiated by this extension to YouTube.
 */
async function ensureHeaderRules() {
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [DNR_RULE_ID],
      addRules: [
        {
          id: DNR_RULE_ID,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [
              { header: 'Accept-Language', operation: 'remove' },
              { header: 'Cookie', operation: 'remove' }
            ]
          },
          condition: {
            urlFilter: '||youtube.com/',
            initiatorDomains: [chrome.runtime.id]
          }
        }
      ]
    });
  } catch (err) {
    console.warn('[YT Original Titles] DNR rule setup warning:', err);
  }
}

async function ensureInitialized() {
  if (initialized) return;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    await ensureHeaderRules();
    const stored = await chrome.storage.local.get([CACHE_STORAGE_KEY, SETTINGS_STORAGE_KEY]);

    if (stored[SETTINGS_STORAGE_KEY]) {
      settings = { ...DEFAULT_SETTINGS, ...stored[SETTINGS_STORAGE_KEY] };
    } else {
      await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: settings });
    }

    const rawCache = stored[CACHE_STORAGE_KEY];
    if (rawCache && typeof rawCache === 'object') {
      const now = Date.now();
      for (const [videoId, entry] of Object.entries(rawCache)) {
        if (!entry || typeof entry.ts !== 'number') continue;
        const ttl = entry.title ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;
        if (now - entry.ts < ttl) {
          cacheMap.set(videoId, entry);
        }
      }
    }

    initialized = true;
  })();

  try {
    await initPromise;
  } finally {
    initPromise = null;
  }
}

function scheduleCachePersist() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    persistCacheNow().catch((err) => {
      console.warn('[YT Original Titles] Failed to persist cache:', err);
    });
  }, 400);
}

async function persistCacheNow() {
  if (cacheMap.size > MAX_CACHE_ENTRIES) {
    const entries = Array.from(cacheMap.entries()).sort((a, b) => a[1].ts - b[1].ts);
    const excess = entries.length - MAX_CACHE_ENTRIES;
    for (let i = 0; i < excess; i++) {
      cacheMap.delete(entries[i][0]);
    }
  }
  const plainObj = Object.fromEntries(cacheMap.entries());
  await chrome.storage.local.set({ [CACHE_STORAGE_KEY]: plainObj });
}

function getCachedTitle(videoId) {
  const entry = cacheMap.get(videoId);
  if (!entry) return undefined;
  const ttl = entry.title ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;
  if (Date.now() - entry.ts >= ttl) {
    cacheMap.delete(videoId);
    return undefined;
  }
  return entry.title;
}

function setCachedTitle(videoId, title) {
  cacheMap.set(videoId, { title: title || null, ts: Date.now() });
  scheduleCachePersist();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runWithQueue(taskFn) {
  return new Promise((resolve, reject) => {
    fetchQueue.push({ taskFn, resolve, reject });
    drainQueue();
  });
}

function drainQueue() {
  while (activeFetches < MAX_CONCURRENT_FETCHES && fetchQueue.length > 0) {
    const { taskFn, resolve, reject } = fetchQueue.shift();
    activeFetches++;
    Promise.resolve()
      .then(taskFn)
      .then(resolve, reject)
      .finally(() => {
        setTimeout(() => {
          activeFetches--;
          drainQueue();
        }, QUEUE_PACING_MS);
      });
  }
}

function decodeHtmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, num) => {
      const cp = Number(num);
      return cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      return cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
    });
}

function extractJsonObjectAfter(text, marker) {
  const idx = text.indexOf(marker);
  if (idx === -1) return null;

  const start = text.indexOf('{', idx + marker.length);
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

async function fetchFromOEmbed(videoId) {
  const url = `https://www.youtube.com/oembed?url=${encodeURIComponent(
    `https://www.youtube.com/watch?v=${videoId}`
  )}&format=json`;

  let lastError = null;
  const retryDelays = [800, 2200];
  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    const res = await fetch(url, {
      credentials: 'omit',
      cache: 'no-store'
    });

    if (res.ok) {
      const data = await res.json();
      if (data && typeof data.title === 'string' && data.title.trim()) {
        return data.title.trim();
      }
      return null;
    }

    const error = new Error(`oEmbed HTTP ${res.status}`);
    error.status = res.status;
    lastError = error;

    // Retry with backoff on transient rate limit / server error
    if ((res.status === 429 || res.status >= 500) && attempt < retryDelays.length) {
      await sleep(retryDelays[attempt]);
      continue;
    }
    throw error;
  }

  throw lastError;
}

async function fetchFromInnertubePlayer(videoId) {
  const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    credentials: 'omit',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      context: {
        client: {
          clientName: 'WEB',
          clientVersion: '2.20250101.00.00'
        }
      },
      videoId
    })
  });

  if (!res.ok) {
    const error = new Error(`Innertube HTTP ${res.status}`);
    error.status = res.status;
    throw error;
  }

  const data = await res.json();
  const detailsTitle = data?.videoDetails?.title;
  if (typeof detailsTitle === 'string' && detailsTitle.trim()) {
    return detailsTitle.trim();
  }

  const microTitle = data?.microformat?.playerMicroformatRenderer?.title?.simpleText;
  if (typeof microTitle === 'string' && microTitle.trim()) {
    return microTitle.trim();
  }

  return null;
}

async function fetchFromWatchHtml(videoId) {
  const url = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&bpctr=9999999999&has_verified=1`;
  const res = await fetch(url, {
    credentials: 'omit',
    cache: 'no-store'
  });

  if (!res.ok) return null;
  const html = await res.text();

  const playerResp =
    extractJsonObjectAfter(html, 'var ytInitialPlayerResponse =') ||
    extractJsonObjectAfter(html, 'ytInitialPlayerResponse =');

  const detailsTitle = playerResp?.videoDetails?.title;
  if (typeof detailsTitle === 'string' && detailsTitle.trim()) {
    return detailsTitle.trim();
  }

  const microTitle = playerResp?.microformat?.playerMicroformatRenderer?.title?.simpleText;
  if (typeof microTitle === 'string' && microTitle.trim()) {
    return microTitle.trim();
  }

  const metaMatch =
    html.match(/<meta\s+name="title"\s+content="([^"]+)"/i) ||
    html.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i);

  if (metaMatch && metaMatch[1]) {
    const decoded = decodeHtmlEntities(metaMatch[1]).trim();
    if (decoded) return decoded;
  }

  return null;
}

async function fetchBatchFromDataApi(videoIds, apiKey) {
  const results = new Map();
  if (!apiKey || videoIds.length === 0) return results;

  for (let i = 0; i < videoIds.length; i += 50) {
    const chunk = videoIds.slice(i, i + 50);
    const url = `https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${encodeURIComponent(
      chunk.join(',')
    )}&key=${encodeURIComponent(apiKey)}`;

    try {
      const res = await fetch(url, { credentials: 'omit' });
      if (!res.ok) {
        console.warn('[YT Original Titles] Data API HTTP', res.status);
        continue;
      }
      const data = await res.json();
      if (Array.isArray(data.items)) {
        for (const item of data.items) {
          const title = item?.snippet?.title;
          if (item?.id && typeof title === 'string' && title.trim()) {
            results.set(item.id, title.trim());
          }
        }
      }
    } catch (err) {
      console.warn('[YT Original Titles] Data API error:', err);
    }
  }

  return results;
}

async function resolveSingleVideoFree(videoId) {
  return runWithQueue(async () => {
    let transientFailure = false;

    try {
      const oembedTitle = await fetchFromOEmbed(videoId);
      if (oembedTitle) return { title: oembedTitle, cacheable: true };
    } catch (err) {
      if (err.status === 404) {
        return { title: null, cacheable: true };
      }
      if (!err.status || err.status === 429 || err.status >= 500) {
        transientFailure = true;
      }
    }

    try {
      const playerTitle = await fetchFromInnertubePlayer(videoId);
      if (playerTitle) return { title: playerTitle, cacheable: true };
    } catch (err) {
      if (!err.status || err.status === 429 || err.status >= 500) {
        transientFailure = true;
      }
    }

    try {
      const htmlTitle = await fetchFromWatchHtml(videoId);
      if (htmlTitle) return { title: htmlTitle, cacheable: true };
    } catch {
      transientFailure = true;
    }

    return { title: null, cacheable: !transientFailure };
  });
}

async function resolveTitles(videoIds) {
  await ensureInitialized();

  const uniqueIds = Array.from(
    new Set(
      (videoIds || []).filter((id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(id))
    )
  );

  const output = {};
  const missingIds = [];

  for (const id of uniqueIds) {
    const cached = getCachedTitle(id);
    if (cached !== undefined) {
      if (cached) output[id] = cached;
    } else {
      missingIds.push(id);
    }
  }

  if (missingIds.length === 0) {
    return output;
  }

  const apiKey = (settings.apiKey || '').trim();
  const stillMissing = [];
  if (apiKey) {
    const apiResults = await fetchBatchFromDataApi(missingIds, apiKey);
    for (const id of missingIds) {
      const title = apiResults.get(id);
      if (title) {
        setCachedTitle(id, title);
        output[id] = title;
      } else {
        stillMissing.push(id);
      }
    }
  } else {
    stillMissing.push(...missingIds);
  }

  await Promise.all(
    stillMissing.map(async (id) => {
      let promise = inFlight.get(id);
      if (!promise) {
        promise = resolveSingleVideoFree(id)
          .then((result) => {
            if (result.title || result.cacheable) {
              setCachedTitle(id, result.title);
            }
            return result.title;
          })
          .finally(() => {
            inFlight.delete(id);
          });
        inFlight.set(id, promise);
      }
      const title = await promise;
      if (title) {
        output[id] = title;
      }
    })
  );

  return output;
}

async function broadcastSettingsUpdate() {
  const tabs = await chrome.tabs.query({
    url: ['https://www.youtube.com/*', 'https://m.youtube.com/*']
  });
  for (const tab of tabs) {
    chrome.tabs.sendMessage(tab.id, { type: 'SETTINGS_UPDATED', settings }).catch(() => {});
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureInitialized().catch(console.error);
});

chrome.runtime.onStartup.addListener(() => {
  ensureInitialized().catch(console.error);
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'GET_TITLES') {
    resolveTitles(message.videoIds)
      .then((titles) => sendResponse({ ok: true, titles }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'GET_SETTINGS') {
    ensureInitialized()
      .then(() => {
        let validCount = 0;
        for (const entry of cacheMap.values()) {
          if (entry && entry.title) validCount++;
        }
        sendResponse({ ok: true, settings, cacheCount: validCount });
      })
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'UPDATE_SETTINGS') {
    ensureInitialized()
      .then(async () => {
        settings = { ...DEFAULT_SETTINGS, ...settings, ...(message.settings || {}) };
        await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: settings });
        await broadcastSettingsUpdate();
        sendResponse({ ok: true, settings });
      })
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'CLEAR_CACHE') {
    ensureInitialized()
      .then(async () => {
        cacheMap.clear();
        await chrome.storage.local.set({ [CACHE_STORAGE_KEY]: {} });
        const tabs = await chrome.tabs.query({
          url: ['https://www.youtube.com/*', 'https://m.youtube.com/*']
        });
        for (const tab of tabs) {
          chrome.tabs.sendMessage(tab.id, { type: 'REAPPLY_ALL' }).catch(() => {});
        }
        sendResponse({ ok: true, cacheCount: 0 });
      })
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  return false;
});
