<p align="center">
  <img src="docs/images/supreme-banner.svg" width="100%" alt="Supreme: A better shared shopping list, with the Supreme grocery tag logo">
</p>

Supreme gives a household one shopping list that remembers what it buys. Add something from the kitchen, check it off at the store, and bring it back next week with its last quantity and note intact. The shared version syncs across devices and keeps working when the supermarket has a weak signal. Switch between Hebrew and English in one tap, without changing what's on the list.

[Try the local demo](#try-the-local-demo) · [Run from source](#run-from-source) · [Staging and troubleshooting](docs/staging.md)

## A look at the list

<p align="center">
  <img src="docs/images/list-desktop-en.webp" width="70%" align="top" alt="Supreme in English on desktop, with the shopping list on the left and past purchases on the right">
  <img src="docs/images/list-mobile-he.webp" width="24%" align="top" alt="Supreme in Hebrew on a phone, with a right-to-left layout">
</p>

- **To buy and past purchases.** Check an item off to move it to history. Restore it with its last quantity, unit and note, or edit it in either list. Removing an item doesn't record a purchase.
- **Search without surprises.** An exact match jumps to the existing item rather than adding another copy. Different varieties and sizes can stay separate. Similar Hebrew names can prompt for a choice, but Supreme never merges them automatically.
- **Two languages, one list.** Hebrew is the default and reads right to left; English reads left to right. The header switch remembers your choice on this browser. The untouched local demo has sample items in both languages; once you use a list, its item names and notes stay as entered.

## Try the local demo

Open `supreme-demo.html` in a desktop browser. If the file arrived as `supreme-demo.html.txt`, remove the `.txt` extension first. The HTML includes the code and fonts, so it needs neither internet access nor npm. Open it in a real browser rather than a messaging app's preview. The standalone demo isn't installable, and persistence depends on how the browser handles `file:` URLs. For a phone, use the local web build below.

The demo runs on one browser with sample items. [Private staging](docs/staging.md) starts empty and adds email-link sign-in and device-to-device sync through Supabase. It does not import demo or existing hosted list data.

## Run from source

Use Node.js 22.12 or later in the 22 series, or Node.js 24 or later, and npm.

```sh
npm ci
npm run dev
```

Open the URL Vite prints (usually `http://localhost:5173`). To try it on a phone connected to the same private Wi-Fi, use `npm run dev -- --host 0.0.0.0` and open the `Network` URL Vite prints. This exposes the development server to other devices on that network, so don't use it on a public network. Plain HTTP on your network generally doesn't support PWA installation or offline reloading.

### Production and offline builds

```sh
npm run build
npm run preview
```

The web build includes a manifest and service worker. On `localhost` or HTTPS in a supported browser, use the browser menu to try installing it. After an initial load and completed cache, the app can reopen offline. This is the local build; see the [staging runbook](docs/staging.md) for the separate Vercel/Supabase build. To generate the self-contained HTML, run `npm run demo:html -- /path/to/supreme-demo.html`.

Local data is tied to the browser and origin. Another browser, a different port, private browsing or clearing site data is not a backup. The local demo does not support concurrent editing in separate tabs.

### Restore Git history from an export

If you received `supreme.bundle`, clone it with `git clone -b main /absolute/path/to/supreme.bundle supreme`. This preserves the original commit IDs. If you received `supreme-source.txt`, it is a Git patch series, not a shell script:

```sh
mkdir supreme && cd supreme
git init -b main
git am /absolute/path/to/supreme-source.txt
```

Set a local Git name and email before applying patches. Configure remotes for your environment and verify the destination before pushing. Supreme's GitHub source is public: never commit secrets, user data, private links, or production logs.

## Code and tests

React, TypeScript and Vite. `src/model.ts` and `src/data/` implement the list and sync rules. `src/App.tsx` contains the UI; `src/i18n/` contains the translations and localized demo data. CSS logical properties mirror the layout while the wordmark, numeric controls and mixed-language text keep their own direction. Heebo is bundled locally under the [OFL license](public/heebo-OFL.txt), and `scripts/pwa.mjs` caches build assets.

```sh
npx playwright install chromium
npm test
npm run test:db
```

Playwright runs the local and mocked staging production builds in desktop Chrome and Android emulation. It covers both languages, a 320px layout, keyboard and touch, edits and history, the manifest, offline reload, and shared-list flows. The Postgres tests run against local PGlite. Browser emulation doesn't verify the physical Android keyboard, home-screen installation or checkout in a real store.

Set `CHROME_BIN` to use an installed Chrome. To take screenshots, run `node scripts/capture.mjs` with `npm run preview` already running, and set `PREVIEW_LANG=en` for English. After editing `src/supreme-mark.svg`, regenerate app icons with `node scripts/brand-icons.mjs` using Playwright Chromium or `CHROME_BIN`.

## What's next

- **Assistant access.** A scoped, revocable API for approved assistants to read and update a list, with a record of who changed what and protection against duplicate requests. No in-app chatbot required.
- **In-store mode.** Group items by aisle, keep quantities and notes visible, and let shoppers mark an item as unavailable without dropping it from the next trip.
- **Products and prices.** Evaluate permitted data sources and how current their availability is before comparing baskets by store. List items remain free text, with no barcode or SKU required. Dictation, paste and multi-item parsing can come later.

[Staging and troubleshooting](docs/staging.md)
