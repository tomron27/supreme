<p align="center">
  <img src="docs/images/supreme-banner.svg" width="100%" alt="Supreme shared shopping lists">
</p>

Supreme is a shared shopping list that remembers what you buy and works when the supermarket has a weak signal.

## Features

- **Private shared lists.** Create separate lists, switch between them, and share one with an invited email address. Google sign-in is the primary option when configured; existing users can also use an email link.
- **Shop in store order, or sort A to Z.** Drag an item to move it in the shared manual order. Use the A–Z toggle to find something faster, then switch back to the same manual order. Alphabetical sorting changes only your view. New and restored items go to the end.
- **Buy, edit and restore.** Check items off, keep notes and quantities in units or kilograms, and expand the Bought section with its chevron. Bought items stay in purchase order and can be restored with their latest details. Supreme suggests likely duplicate names without merging them.
- **Export from the To buy header.** Preview the list, copy it, download a plain-text file, or print it. The export starts with active items only; opt in to include bought items. Nothing is sent automatically.
- **Offline and bilingual.** Changes queue when offline and sync after reconnecting. Switch between Hebrew (right to left) and English without changing your items.
- **Scoped agent access.** Use the Agent API for a list you choose, with separate read and write permissions. Preview a bulk import before writing and resume it in batches if needed.

## Screenshots

All screenshots show synthetic grocery items in the local demo.

**Desktop (English): manual order with the Bought section expanded**

<img src="docs/images/list-desktop-en.webp" width="820" alt="Supreme desktop in English with manual reorder handles, quantities, notes, the sort and export controls, and expanded bought items">

**Mobile (Hebrew): alphabetical view and export preview**

<p>
  <img src="docs/images/list-mobile-he.webp" width="320" alt="Supreme mobile in Hebrew, in alphabetical order, with the sort toggle and Export at the top left of the shopping list">
  <img src="docs/images/list-export-he.webp" width="320" alt="Supreme export preview in Hebrew with options to copy, download text, or print and an unchecked option to include bought items">
</p>

## Run and test

Use Node.js 22.12+ (22.x) or 24+.

```sh
npm ci
npm run dev
npx playwright install chromium
npm test
npm run test:db
```

`npm run dev` opens the local demo. Browser tests cover desktop and Android emulation, using a test backend. Database tests run the migrations against local Postgres (PGlite).

## Deploy

1. Apply the numbered migrations to an owner-managed Supabase project. Follow the [staging runbook](docs/staging.md) to set up the initial owner, the invite-only signup hook, and the exact Auth redirect.
2. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in the Vercel project. Set `VITE_SUPREME_GOOGLE_AUTH=enabled` only after the Google provider and the signup gate have been verified. Keep the staging CSP aligned with the Supabase project's API hostname.
3. Deploy the linked project to Vercel. `vercel.json` runs `npm run build:staging` and serves `dist-staging`. Verify sign-in, invitation acceptance, list isolation, and two-device sync before inviting anyone.

This repository is public. Never commit credentials, personal data, private links, or diagnostic exports.

## Agent API

See the [Supreme Agent API v1 guide](docs/agent-api.md) for creating a scoped credential, request examples, and response limits.
