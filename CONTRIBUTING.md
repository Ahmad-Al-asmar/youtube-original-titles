# Contributing to YouTube Original Titles

Thank you for your interest in contributing!

## Development Setup
1. Clone or download this repository.
2. Open `chrome://extensions` (or your Chromium browser's extensions page).
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the repository root folder.
5. After editing files, click the **Reload** button on the extension card and refresh any open YouTube tab.

## Checks Before Opening a Pull Request
Make sure all JavaScript and JSON files remain valid:

```bash
node --check background.js
node --check content.js
node --check popup.js
```

Also ensure every locale file under `_locales/*/messages.json` stays valid JSON and keeps the exact same keys as `_locales/en/messages.json` when adding or editing UI strings. Pull requests adding new languages are very welcome!

## Reporting Issues
YouTube frequently updates its DOM (`yt-lockup-view-model`, Polymer components, Shorts cards, etc.). If you spot a card or page where titles stay translated:
- Include the YouTube page type (Home, Subscriptions, Search, Watch page, Shorts).
- Include a sample public video URL if possible.
- Mention your browser name and version.
