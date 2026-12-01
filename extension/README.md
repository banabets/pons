# Pons Pays: browser extension

Adds a small card to token pages on ponsfamily.com (`/launchpad/0x…`) showing what the
creator actually made, the volume behind it, the peak, and who launched it, with a link
to the full page on ponspays.xyz.

Works on Chrome, Edge, Brave and other Chromium browsers (Manifest V3).

## Try it locally

1. Open `chrome://extensions` (Edge: `edge://extensions`, Brave: `brave://extensions`).
2. Turn on **Developer mode**.
3. **Load unpacked** → pick this `extension/` folder.
4. Open any token on ponsfamily.com.

After changing code, hit the reload icon on the extension's card in `chrome://extensions`.

## How it works

- `content.js` runs on ponsfamily.com, watches the URL (it's a single-page app) and draws
  the card inside a closed Shadow DOM so Pons's styles can't break it (and ours can't break theirs).
- `background.js` fetches `https://www.ponspays.xyz/api/pons?r=token&a=…` (the page's
  origin can't, because of CORS) and caches each token for 40 s.
- The "–" button shrinks it to a pill; that choice is remembered (`chrome.storage.local`).
- Clicking the toolbar icon opens a popup (`popup.html` / `popup.js`): total paid to creators,
  top earners, search by name/ticker or pasted `0x…`, and the token in the current tab
  (read via `activeTab`, only when you open the popup).

No wallet access, no tracking, nothing sent anywhere except the token address to ponspays.xyz.

## Build

```bash
sh extension/build.sh
```

Makes `downloads/pons-pays-extension.zip` (the one ponspays.xyz/extension serves; commit it and
deploy) and `pons-pays-extension.zip` (for the stores, git-ignored). Run it after every change here.

## Publish

- **Chrome Web Store**: developer account (one-time $5), upload the zip. Privacy tab:
  single purpose "show creator earnings on Pons token pages"; host permission justification
  "fetch token data from ponspays.xyz"; no user data collected.
- **Edge Add-ons**: free, same zip at partner.microsoft.com.
- Brave and other Chromium browsers install straight from the Chrome Web Store.

Bump `version` in `manifest.json` for every new upload.
