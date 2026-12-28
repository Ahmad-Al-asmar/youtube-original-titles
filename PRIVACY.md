# Privacy Policy — YouTube Original Titles

**YouTube Original Titles** is designed for privacy and runs 100% locally in your browser.

## Data Collection
- We **do not** collect, store, sell, or transmit any personal information, browsing history, YouTube account data, or analytics to any third-party server.

## Network Requests
To retrieve a video's original untranslated title, the extension's background service worker only contacts official YouTube / Google endpoints:
1. `https://www.youtube.com/oembed` (with `credentials: 'omit'` and `Cookie` / `Accept-Language` headers stripped via `declarativeNetRequest` for extension-initiated requests only).
2. `https://www.youtube.com/youtubei/v1/player` and `https://www.youtube.com/watch` as fallbacks if embedding is disabled.
3. `https://www.googleapis.com/youtube/v3/videos` **only if** you voluntarily enter your own optional YouTube Data API v3 key in Advanced Settings.

## Local Storage
- Settings (enabled state, display mode, Shorts toggle, optional API key) and a local cache of resolved video titles (up to 2,500 entries, 7-day TTL) are stored exclusively in `chrome.storage.local` on your device.
- You can clear the local cache at any time from the extension popup.
