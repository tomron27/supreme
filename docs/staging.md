# Supreme staging

Staging is a separate HTTPS URL. Do not point any existing installation or shared URL at it. The staging database starts empty. The standalone/demo and the existing hosted list are separate: their browser data and purchase history are not copied. Migration requires a separate export/import decision and a chosen source device.

## Deploy (owner-only initially)

1. Under the owner's account, create a **Supabase Free** project dedicated to staging. Apply all numbered SQL files under `supabase/migrations/`, in filename order, once each through the owner dashboard SQL Editor (or with the linked Supabase migration CLI). The migration creates the one list and publishes its revision table. Do not apply it to an unrelated Supabase database.
2. In Authentication, keep the Email provider enabled. Keep the default **Magic link or OTP** template as a one-time email link. Supabase Free requires custom SMTP to edit that template. Disable public user signups. In the dashboard's Authentication Users screen, create a **confirmed** user for the owner's exact approved email; do not create a housemate or send an invitation for the staging test. If the dashboard requires an initial password, use a new strong random credential, not a shared or reused password. The app sends a one-time email link; it must be opened in the same browser and on the same device that requested it.
3. As the database owner, resolve the Auth user ID from the approved email. Confirm it returns exactly one user, and add only that Auth user to the singleton list. This is app membership, not Supabase organization membership:

   ```sql
   select id, email, email_confirmed_at from auth.users
     where lower(email) = lower('<approved-owner-email>');
   select id, revision from public.grocery_lists;

   insert into public.grocery_members (list_id, user_id)
     values ('<list-uuid>', '<confirmed-auth-user-uuid>') on conflict do nothing;
   ```

4. In the owner's personal Vercel Hobby account, import the GitHub repository and limit the Vercel GitHub installation to **Supreme only**. Root directory is the repo root, Node.js 22.x. `vercel.json` selects Vite, `npm ci`, `npm run build:staging`, and `dist-staging`. Set `VITE_SUPABASE_URL` (project API URL) and `VITE_SUPABASE_PUBLISHABLE_KEY` (`sb_publishable_...`) for this staging deployment only. These browser values are baked into the build, so re-deploy after changing them. The Content Security Policy in `vercel.json` permits API and Realtime connections to the exact Supabase project host. If you change projects, update both the HTTPS and WSS entries to the new public API host. Never use a `service_role` credential, `sb_secret_` key, database password, or SMTP/OAuth secret as Vercel frontend variables. Staging refuses to build without the browser-safe configuration.
5. Set the staging HTTPS URL as the Supabase Site URL. Allow the exact staging origin with its root path as an Auth redirect. The app uses browser PKCE to exchange the callback locally. Verify that the Vercel URL serves the app, and if Testing/Preview deployment protection is on, choose an accessibility setup consistent with the owner-only test. The app enforces Supabase membership independently of whether the app shell is reachable.
6. Smoke-test: owner requests a separate sign-in link in each browser, then signs in on Android and desktop, adds one harmless test item, sees it on the second device without a refresh, edits its quantity and note, buys it with no banner, restores it, then removes it. Check a signed-out browser cannot see the list; also verify a real nonmember can see neither grocery contents nor Realtime revision data. Retest offline on a physical Android: open online first, wait for app install/cache, go offline, edit, reload, and reconnect. Sign out on the test device when finished. Report actual URL and results separately; a successful build is not a live smoke test.

## Behavior and privacy

- Supreme's GitHub source is public, and the staging sign-in page is reachable without signing in. Grocery data stays behind sign-in and membership checks. Never put real user data, secrets, diagnostic exports, or private links in source, commits, public issues, or pull requests. GitHub secret scanning and push protection help catch supported credential formats, but review every change before pushing.
- Hebrew (right to left) is the default. The header switches the interface to English (left to right), including on the sign-in screen. Language is a browser preference and is not synced. Item names and notes keep the text people entered.
- One household, one list. Only Auth user IDs in `grocery_members` can access its snapshot, mutations, or Realtime revision. Externally visible clients use the publishable key and their own session. Item/history and receipts are not directly exposed. RLS and membership checks enforce server authorization, not the UI.
- Add/save/remove/check actions apply immediately on the originating device. Failed network writes are queued by operation ID in device storage. Postgres applies edits atomically; replaying the same action never records a second purchase. Realtime is a version signal, not a copy of grocery data. Clients also reconcile after reconnect, on app visibility and periodically while visible.
- Names are trimmed and NFC-normalized; the database prevents duplicate canonical names. A single Hebrew word that matches after removing common endings, or is one letter off on a longer word, prompts for confirmation instead of silently merging; multiword variants are left alone. The latest quantity, note and unit (units by default, or kg with up to 3 decimals) are stored separately from past purchases. We keep the newest 20 purchases per name. An edit or check targeting an older active incarnation cannot overwrite or buy a restored instance. Edits within the same instance take effect in server acceptance order; quantity and note save together.
- A short tap on a history row restores it, except for the pencil, which edits. Long-press opens the editor on either list. Rename preserves history. Ordinary removal keeps past purchases; confirmed deletion clears the record and past purchases. History rows are already off the active list.
- After first sign-in and list load, the device keeps a local copy to work offline. It is tied to that account/browser, not intended as a backup; a shared browser profile or someone who can inspect its site data can read local copies. Sign-out removes the copy on this device; if operations are queued, sync before signing out. Revoking membership blocks future cloud access, but cannot remotely erase state already downloaded to an offline device.
- Free Supabase projects can pause after a week of inactivity. If paused, use the owner dashboard to restore availability rather than upgrading or deliberately generating traffic. Confirm actual plan and terms at setup.

## Diagnostics

- On the staging app, open **Diagnostics** and choose **Download log** to download the recent diagnostics as JSON. It keeps up to 160 events from the last 24 hours on this browser; it can use a temporary in-memory buffer when storage is unavailable. Exporting does not send the file to anyone. **Clear from device** clears that browser's copy, not existing server records. This works from the sign-in screen too, so a sign-in failure can still be reported.
- A signed-in list member's app sends bounded batches to `public.supreme_record_diagnostics` after successful sync. This records allowlisted app, sign-in, list action, snapshot, offline queue, storage, Realtime and retry events. The server records each new grocery operation's final committed `applied` or `noop` outcome in the same transaction as its receipt. Match the `operationId` in the export with `operation_id` in Postgres. No email, item name, quantity, note, URL, token, request body, or raw error text is written to the app diagnostics. Build hashes, random IDs, bounded counters, timestamps, and allowlisted error classes are retained. Failed sign-ins that never establish an authorized session and events not yet synced stay local.
- In **Supabase → SQL Editor**, the project admin can read the private durable table. It isn't directly readable by app clients, including signed-in members. It keeps at most 4,000 live rows across client and DB events. Each subsequent write also removes records older than 14 days; an idle project can retain old rows until the next write or an admin runs `select supreme_private.prune_diagnostics();`.

  ```sql
  select received_at, client_at, source, event_kind, outcome, action_kind, error_code,
         operation_id, queue_size, revision, attempt, app_build
  from supreme_private.diagnostic_events
  order by seq desc limit 100;
  ```

- For provider-side delivery, use **Supabase → Logs / Logs Explorer** and filter Auth for mail/login, PostgREST and Postgres for database request failures, and Realtime for connection/service failures. Provider logs can include service metadata, so don't copy them into a public bug report. Supabase Free currently lists one day of API/Database log retention. See [Supabase Logs](https://supabase.com/docs/guides/platform/logs) and [pricing](https://supabase.com/pricing).
- In **Vercel → Deployments**, open the matching build and inspect **Build Logs**. Check its Git commit, outcome, Node version and build command. **Vercel → Logs** shows retained Vercel runtime requests/errors, currently one hour on Hobby; this is a static frontend, so app actions go to Supabase, not a Vercel function. Provider-native Vercel logs and Supabase logs aren't copied to the application diagnostics table. See [Vercel runtime logs](https://vercel.com/docs/logs/runtime) and [Vercel build logs](https://vercel.com/docs/deployments/logs).
- Hobby limits automatic private-repo deploys to the connected owner's GitHub author. Use an owner-authored GitHub commit or an authenticated owner-managed CLI deployment; do not impersonate an author or grant the GitHub app access to other repos. See [Vercel private-repo commit restrictions](https://vercel.com/docs/deployments/troubleshoot-project-collaboration).

## Household entry: decide before enabling

The default Supabase email sender can deliver only to project-team addresses and has a two-per-hour limit. Do not add a housemate as a Supabase team member to get around this. For two existing Gmail accounts, **prefer Google sign-in with just `openid`, `email`, `profile`**. Set up an owner-managed Google Cloud OAuth client and the Supabase provider; register the exact callback and the app redirect; add the browser PKCE callback. Use an email allowlist on user creation plus the existing UUID membership check on grocery data. Google documents a testing-mode exception to the seven-day expiry for sign-in limited to basic identity scopes. Smoke-test the installed Android PWA to ensure it returns to the right browser/device context. This is not implemented or enabled in owner-only email-link staging.

If email OTP is preferred, enable a custom SMTP sender in Supabase. Resend has a Free plan for this volume, but multi-recipient sending needs a verified domain the owner controls and DNS setup, not just a Gmail registration. This is an extra account and mail-delivery dependency; don't buy a domain or share SMTP access without the owner's separate decision.

Sources:
- https://supabase.com/docs/guides/auth/auth-email-passwordless
- https://supabase.com/docs/guides/auth/auth-smtp
- https://supabase.com/docs/guides/auth/social-login/auth-google
- https://supabase.com/docs/guides/auth/auth-hooks/before-user-created-hook
- https://support.google.com/cloud/answer/15549945
- https://resend.com/pricing
- https://resend.com/docs/dashboard/domains/introduction
- https://supabase.com/pricing
- https://vercel.com/docs/frameworks/frontend/vite

## Local validation

```sh
npm ci
npx playwright install chromium
npm run test:db
npm test
```

`npm test` builds the local demo and staging with a fake Supabase URL. Browser tests intercept HTTP and WebSockets and never use a real project. `npm run test:db` runs the actual SQL against PGlite (Postgres) with local stand-ins for Supabase's roles, `auth.uid()`, and the Realtime publication. It verifies authorization, mutation outcomes, receipts, and history; it does not emulate Supabase's Realtime delivery, email delivery, or deploy settings.

To connect a private local staging build to a real project, copy `.env.example` to `.env.staging.local`, supply the two browser variables, run `npm run build:staging`, then `npm run preview -- --outDir dist-staging`. Never commit a `.env.*` file. Normal `npm run build` and `npm run demo:html` still generate the offline demo, even if staging env values exist.
