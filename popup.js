const enabledToggle = document.getElementById('enabledToggle');
const shortsToggle = document.getElementById('shortsToggle');
const statusBadge = document.getElementById('statusBadge');
const tabRestoredEl = document.getElementById('tabRestored');
const cacheCountEl = document.getElementById('cacheCount');
const clearCacheBtn = document.getElementById('clearCacheBtn');
const apiKeyInput = document.getElementById('apiKeyInput');
const saveApiBtn = document.getElementById('saveApiBtn');
const apiMsgEl = document.getElementById('apiMsg');
const modeRadios = document.querySelectorAll('input[name="displayMode"]');

function t(key, fallback = '') {
  try {
    return chrome.i18n.getMessage(key) || fallback;
  } catch {
    return fallback;
  }
}

function applyLocalization() {
  const dir = t('@@bidi_dir', 'ltr');
  const lang = (chrome.i18n && chrome.i18n.getUILanguage && chrome.i18n.getUILanguage()) || 'en';
  document.documentElement.dir = dir;
  document.documentElement.lang = lang;

  for (const el of document.querySelectorAll('[data-i18n]')) {
    const key = el.getAttribute('data-i18n');
    const msg = t(key);
    if (msg) el.textContent = msg;
  }

  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) {
    const key = el.getAttribute('data-i18n-placeholder');
    const msg = t(key);
    if (msg) el.setAttribute('placeholder', msg);
  }
}

function updateBadge(enabled) {
  if (enabled) {
    statusBadge.textContent = t('statusOn', 'Active');
    statusBadge.className = 'badge badge-on';
  } else {
    statusBadge.textContent = t('statusOff', 'Paused');
    statusBadge.className = 'badge badge-off';
  }
}

async function sendSettingsUpdate(patch) {
  const res = await chrome.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    settings: patch
  });
  if (res && res.ok && res.settings) {
    updateBadge(res.settings.enabled);
  }
}

async function loadInitialState() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
    if (res && res.ok && res.settings) {
      enabledToggle.checked = !!res.settings.enabled;
      shortsToggle.checked = res.settings.includeShorts !== false;
      apiKeyInput.value = res.settings.apiKey || '';
      updateBadge(enabledToggle.checked);

      for (const radio of modeRadios) {
        radio.checked = radio.value === (res.settings.displayMode || 'original');
      }

      cacheCountEl.textContent = String(res.cacheCount || 0);
    }
  } catch {
    // Ignore
  }

  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab && activeTab.id && activeTab.url && activeTab.url.includes('youtube.com')) {
      const tabStats = await chrome.tabs.sendMessage(activeTab.id, { type: 'GET_TAB_STATS' });
      if (tabStats && tabStats.ok) {
        tabRestoredEl.textContent = String(tabStats.restoredCount || 0);
      }
    }
  } catch {
    // Active tab might not have content script loaded yet
  }
}

enabledToggle.addEventListener('change', () => {
  sendSettingsUpdate({ enabled: enabledToggle.checked });
});

shortsToggle.addEventListener('change', () => {
  sendSettingsUpdate({ includeShorts: shortsToggle.checked });
});

for (const radio of modeRadios) {
  radio.addEventListener('change', () => {
    if (radio.checked) {
      sendSettingsUpdate({ displayMode: radio.value });
    }
  });
}

clearCacheBtn.addEventListener('click', async () => {
  clearCacheBtn.disabled = true;
  clearCacheBtn.textContent = t('clearingCacheBtn', 'Clearing...');
  try {
    const res = await chrome.runtime.sendMessage({ type: 'CLEAR_CACHE' });
    if (res && res.ok) {
      cacheCountEl.textContent = '0';
      tabRestoredEl.textContent = '0';
      clearCacheBtn.textContent = t('clearedCacheBtn', 'Cleared & Rescanning!');
    }
  } finally {
    setTimeout(() => {
      clearCacheBtn.disabled = false;
      clearCacheBtn.textContent = t('clearCacheBtn', 'Clear Cache & Rescan');
    }, 1200);
  }
});

saveApiBtn.addEventListener('click', async () => {
  const apiKey = apiKeyInput.value.trim();
  await sendSettingsUpdate({ apiKey });
  apiMsgEl.textContent = apiKey
    ? t('apiSavedMsg', 'API key saved')
    : t('apiClearedMsg', 'Key cleared (using free mode)');
  setTimeout(() => {
    apiMsgEl.textContent = '';
  }, 2500);
});

applyLocalization();
loadInitialState();
