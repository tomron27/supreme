<p align="center">
  <img src="docs/images/supreme-banner.svg" width="100%" alt="Supreme shared shopping lists">
</p>

Supreme is a shared shopping list that remembers what you buy and works when the supermarket has a weak signal.

## Features

- **Private shared lists.** Create separate lists, switch between them, and share one with an invited email address. Google sign-in is the primary option when configured; existing users can also use an email link.
- **Shop in store order.** Drag the handle on an item to move it. Everyone on the list sees the same order. New and restored items go to the end; past purchases stay in time order.
- **Buy, edit and restore.** Check items off, keep notes and quantities in units or kilograms, and restore items with their latest details. Supreme suggests likely duplicate names without merging them.
- **Offline and bilingual.** Changes queue when offline and sync after reconnecting. Switch between Hebrew (right to left) and English without changing your items.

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
