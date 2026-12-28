<p align="center">
  <img src="icons/icon128.png" alt="YouTube Original Titles Logo" width="72" />
</p>

<h1 align="center">YouTube Original Titles</h1>

<p align="center">
  A free, lightweight, open-source <strong>Manifest V3</strong> Chrome/Chromium extension that restores the <strong>original untranslated titles</strong> of YouTube videos and prevents YouTube's automatic title translation.
</p>

<p align="center">
  <a href="https://github.com/Ahmad-Al-asmar/youtube-original-titles/releases/latest">
    <img src="https://img.shields.io/github/v/release/Ahmad-Al-asmar/youtube-original-titles?style=flat-square&color=ff2626" alt="Latest Release" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/github/license/Ahmad-Al-asmar/youtube-original-titles?style=flat-square" alt="MIT License" />
  </a>
</p>

Works out of the box with **zero configuration and no paid APIs**.

## Preview

### Before & After
![Before and After Comparison](assets/before-after.png)

### Extension Popup (12 Languages Supported)
![Extension Popup Preview](assets/popup-preview.png)

**Supported UI Languages:** English (`en`), Arabic (`ar`, RTL), Spanish (`es`), French (`fr`), German (`de`), Turkish (`tr`), Portuguese – Brazil (`pt_BR`), Russian (`ru`), Japanese (`ja`), Korean (`ko`), Simplified Chinese (`zh_CN`), Hindi (`hi`).

## Features
- **100% Free & Zero Setup:** Works immediately using YouTube's public `oEmbed` endpoint with `youtubei/v1/player` and `/watch` metadata fallbacks (optional support for your own free YouTube Data API v3 key for 50-video batching).
- **Two Display Modes:**
  - **Original Only:** Cleanly replaces translated titles with the creator's original title.
  - **Original + Translated:** Displays the original title with YouTube's translated title subtly underneath.
- **Full YouTube SPA Support:** Handles Home, Subscriptions, Search, Watch page (including tab title), sidebar recommendations, Playlists, Shorts, and modern `yt-lockup-view-model` cards.
- **DOM Recycling Safe:** Tracks video IDs per card element to prevent stale titles during YouTube's virtualized feed recycling.
- **Smart Caching & Pacing:** Local `chrome.storage.local` cache (up to 2,500 titles, 7-day TTL), request deduplication, concurrency control, and automatic retry on rate limits.
- **Smart DeArrow Coexistence:** Preserves DeArrow thumbnails, buttons, and anti-clickbait titles in the original language, while automatically restoring the creator's original title whenever the visible title is in a different language.
- **12 UI Languages (i18n):** Automatically adapts to your browser language (including RTL support for Arabic).

## Installation

### Option 1: Install from Releases (Recommended)
1. Download the latest `.zip` archive from the [Releases](https://github.com/Ahmad-Al-asmar/youtube-original-titles/releases) page and extract it.
2. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
3. Enable **Developer mode** (top right).
4. Click **Load unpacked** and select the extracted folder.

### Option 2: Load Directly from Source
1. Clone this repository:
   ```bash
   git clone https://github.com/Ahmad-Al-asmar/youtube-original-titles.git
   ```
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the cloned folder.

## How It Works
1. `content.js` observes YouTube navigation (`yt-navigate-finish`, `yt-page-data-updated`) and visible video cards via `IntersectionObserver` + `MutationObserver`.
2. `background.js` fetches unlocalized titles in the background with `credentials: 'omit'` while stripping `Accept-Language` and `Cookie` headers strictly for extension-initiated YouTube requests using `declarativeNetRequest` session rules.
3. Resolution order:
   - **YouTube oEmbed** (`youtube.com/oembed`) with automatic backoff on HTTP 429/5xx.
   - **Innertube Player** (`youtubei/v1/player`) fallback when embedding is disabled.
   - **Watch HTML** metadata fallback (`ytInitialPlayerResponse` / `<meta name="title">`).
   - *(Optional)* **YouTube Data API v3** (`videos.list`) if you supply your own free API key in Advanced Settings.

## Privacy
This extension collects **zero** user data and sends **zero** telemetry. Read the full [Privacy Policy](PRIVACY.md).

## Contributing
Contributions, bug reports, and DOM selector updates are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md).

## License
Licensed under the [MIT License](LICENSE).

---

## نبذة بالعربية
إضافة مجانية ومفتوحة المصدر لمتصفحات كروم وكروميوم (Manifest V3) لإلغاء الترجمة التلقائية لعناوين فيديوهات يوتيوب وعرض العنوان الأصلي دائمًا:
- تعمل فورًا بدون الحاجة لأي اشتراك أو API Key مدفوع.
- تدعم وضعين للعرض: **الأصلي فقط** أو **الأصلي + المترجم بخط خفيف تحته**.
- تدعم الصفحة الرئيسية، الاشتراكات، البحث، صفحة المشاهدة، وShorts، وتتوافق بذكاء مع **DeArrow**، وتتوفر بـ **12 لغة واجهة** (العربية، الإنجليزية، الإسبانية، الفرنسية، الألمانية، التركية، البرتغالية، الروسية، اليابانية، الكورية، الصينية، والهندية) تلقائيًا حسب لغة المتصفح.
