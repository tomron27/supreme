# Supreme staging runbook

Deploy to a separate staging project. Do not repoint, import, or replace any existing shared grocery File. A fresh project starts with one empty list; an upgrade keeps its original list and history.

## 1. Database and first owner

- Use an owner-managed Supabase project. Back up the current database and apply the numbered files in `supabase/migrations/` once, in order. The multi-list migration will stop if the original list already has more than one member; agree on its owner and plan the migration before retrying. Do not assume which member should own it.
- Keep public signup and anonymous sign-in off at this point. Keep the Email provider on, email confirmation on, and manual identity linking off. The default email link is a fallback for existing accounts, not a way to register. Keep the owner on a verified email address.
- On a **fresh install**, create and confirm the initial owner's Auth user from the dashboard. Find its actual ID under Authentication > Users and the original list ID in SQL Editor. Then insert the owner membership. On an **upgrade** with a single existing member, the migration assigns them ownership; do not create a new owner account.

  ```sql
  select id from public.grocery_lists where is_legacy;
  insert into public.grocery_members (list_id, user_id, role)
    values ('<original-list-id>', '<confirmed-owner-auth-user-id>', 'owner');
  ```

On a deployment with the registration-capacity migration, provision the two approved app-admin emails directly into `supreme_private.app_admins` using the owner-only SQL connection, never Git. Exactly one can have `may_onboard=true`. New Google accounts need a pending invitation from that person and an available account slot. The cap counts all ten Auth accounts, including admins. Other list owners can share only with confirmed, already-registered accounts. App-admin status does not grant list access or permission to edit roles. Set the roles immediately after applying the migration and verify them before allowing signups. The existing email-login flow cannot create an account.

## 2. Google sign-in, without open signup

1. In an owner-managed [Google Cloud project](https://console.cloud.google.com/), open Google Auth Platform. Set the app name and support/developer contacts in Branding. Choose **External** in Audience and leave it in Testing initially. Use only `openid`, `userinfo.email`, and `userinfo.profile` in Data Access. Do not request Gmail, Drive, or other scopes. Google's basic identity-scope exception can allow OAuth for non-test users; **the Supabase signup hook is the gate**, not the Google test-user list.
2. In Clients, create a **Web application** client. Set the exact HTTPS app origin (without the path) as the JavaScript origin. Add the callback URL displayed under Supabase Authentication > Sign In / Providers > Google (normally `https://<project-ref>.supabase.co/auth/v1/callback`) as the exact authorized redirect URI. Paste the Client ID and secret directly into the Google provider in Supabase. Leave missing/unverified email and skip-nonce options off. Never put the secret in Vercel, a frontend variable, Git, a message, or a diagnostic export.
3. In Supabase Authentication > URL Configuration, use the exact app root URL as Site URL and add that exact URL to Redirect URLs. Do not add wildcards. The web app uses PKCE and keeps the invitation in this browser during the redirect.
4. **Before enabling new Google accounts**, go to Supabase Authentication > Hooks. Enable **Before User Created** with **Postgres** and function `public.supreme_before_user_created`. Confirm that the function allows only the Google provider for an email with a pending invitation, and denies all other new accounts. No direct list membership comes from OAuth; the invited person must use the matching invitation link with the same confirmed email.
5. Only once the hook, redirect, and provider have been verified in staging, enable Google and then turn on Auth's **Allow new users to sign up** setting so the hook can admit invited Google users. Keep anonymous sign-in off. The toggle alone would open registration without the hook. Test one invited and one uninvited Google account before broadening access; if an uninvited account is created, turn off new signups immediately and diagnose the hook before retrying. Keep email as an existing-account fallback; do not add people to the Supabase organization to get around email rate limits.

Sources: [Google OAuth with Supabase](https://supabase.com/docs/guides/auth/social-sign-in/auth-google?platform=web), [Google Audience](https://support.google.com/cloud/answer/15549945?hl=en), [Supabase signup hook](https://supabase.com/docs/guides/auth/auth-hooks/before-user-created-hook).

## 3. Build, release, and check

- In the owner's Vercel project, set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (`sb_publishable_...`). The only browser-visible credentials should be the publishable key and each signed-in user's own session. Add `VITE_SUPREME_GOOGLE_AUTH=enabled` once the Google provider is ready. If changing Supabase projects, replace both the HTTPS and WSS project origins in the CSP in `vercel.json`.
- Use Node.js 22.x on Vercel. Its project config runs `npm ci`, then `npm run build:staging`, and serves `dist-staging`. Deploy from the reviewed Git commit or via CLI with a one-project token. Limit the Vercel GitHub installation to Supreme. If the repository becomes private, Hobby Git deploys may require the linked owner's Git author; use approved CLI access rather than impersonating an author.
- Test on two browsers with distinct authorized users. Create two lists, invite to one, confirm the other remains hidden, then move an item on Android and confirm the new order reaches the other browser without a refresh. Open the wrong-account link and confirm no access. Check the original list, offline reorder and reconnect, and both languages. The owner's first sign-in may use email; the default sender can be rate-limited. The app does not send list invitations. Owners copy the seven-day link to the intended recipient themselves.

## Privacy and troubleshooting

The repo and staging sign-in page can be public; shopping lists, history, memberships, and invitations are controlled server-side. Copy invitation links only to the intended recipient. The link alone is insufficient: access also requires a matching confirmed email and explicit acceptance. Cancelling a pending invitation does not remove a member who already accepted it.

A signed-in browser keeps local list copies for offline use. Use your own browser profile. Sign out after queued changes sync to clear it. Removing access on the server cannot remotely erase a copy previously saved on a disconnected device.

The app's Diagnostics panel exports a local JSON file without item names, notes, emails, URLs, or tokens. The private `supreme_private.diagnostic_events` table retains up to 4,000 rows and prunes rows older than 14 days on a later write. Match local `operationId` with `operation_id` for a commit outcome. For login or delivery failures, check the Supabase Auth logs; for builds, use Vercel Deployment logs. Keep exports, real data, screenshots of private lists, and account details out of public issues and pull requests.
