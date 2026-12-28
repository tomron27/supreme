# Reviewing Supreme

This file is for someone reviewing the app from outside: a person or an agent who has the repository and nothing else. It says what the app is, where the decisions live, how to run it without any credentials, and what we would most like attacked.

## What the app is

Supreme (סוּפְּרִים) is a shared shopping list for a household and for the agents that act for it. One list, many people, and an AI assistant that can read the list and, with permission, change it.

- Frontend: React 19, TypeScript, Vite, in `src/`. Hebrew is the primary language and the layout is RTL there; English is a full second language.
- Data: Supabase Postgres, reached only through SQL functions. The browser never touches a table directly.
- Accounts: invite only. A person joins through an invitation bound to their email, and Google is the only sign-in provider in production.
- Agents: an MCP server at `POST /api/mcp`, reached with OAuth 2.1 (dynamic client registration, PKCE `S256`, rotating refresh tokens). The old agent REST API is closed and answers `410 Gone`. See `docs/mcp.md`.

The security shape that matters: **a token reaches exactly one list and one role**. No tool or endpoint takes a list identifier; the key decides. Owners manage lists, invitations and connections in the app, never through an agent.

## Ground rules

- The live deployment is invite only and holds one household's real shopping data. Do not create accounts, do not try to sign in, do not attempt to reach the database, and do not scan or load-test the live hosts.
- Everything below runs locally with no credentials. That is the intended way to review behaviour.
- Do not commit real data, invitation links, keys, account details or diagnostic dumps.
- Report findings as issues or review comments. Do not publish exploit steps against the live deployment.

## Run it

```sh
npm ci
npx playwright install chromium
npm run dev      # local demo: no account, no Supabase, state stays in the browser
npm test         # browser suite, runs against a mock backend
npm run test:db  # runs the real migrations in an in-process Postgres (PGlite)
npm run build
```

`npm test` covers the interface in desktop Chromium and in Android emulation. `npm run test:db` executes the actual migration files, so the SQL functions, grants and policies can be exercised without a server.

## Where the decisions live

| Area | Start here |
| --- | --- |
| Schema, permissions, policies | `supabase/migrations/`, in order. `20261224000400_invite_only_lists.sql` and `20261226000300_human_list_roles.sql` set the permission model; `20261228000200_mcp_oauth.sql` and `20261228000400_oauth_rate_and_replay.sql` cover agent access. |
| App logic and sync | `src/data/`, `src/model.ts`, `src/App.tsx` |
| Agent surface | `server/supreme-agent-api.mjs` (gateway), `server/supreme-oauth.mjs`, `api/mcp.mjs`, `api/oauth/`, `api/v1/` |
| Agent documentation | `docs/mcp.md`, `docs/agent/` |
| Browser tests | `tests/` |
| Database tests | `tests-db/` |
| Deployment and operations | `docs/staging.md` |

## What we would most like attacked

1. **List isolation.** Can a token or session issued for one list read or write another? The place to look is every `supreme_private` function that takes `p_list`: does it re-check membership and role on every call, or trust an argument?
2. **Function exposure.** Every function is revoked from `public`, `anon` and `authenticated` and then granted deliberately. Look for a function that is callable by the wrong role, or a `security definer` function without a fixed `search_path`.
3. **Invitations and share links.** Can an invitation be reused, redirected to another email, or accepted after revocation? Can a share link escalate a role, or survive its expiry?
4. **OAuth.** Can the consent page be steered to a redirect URI the client did not register? Can a used authorization code be replayed, or a revoked connection restored with its refresh token? Are the rate limits on registration, client lookup and token exchange actually enforced?
5. **Sync and concurrency.** The client sends operations with a revision and an idempotency id (`supreme_private.operation_receipts`). Can a crafted operation write outside its list, skip a permission check, or resurrect a deleted item or list?
6. **Content and copy.** The Hebrew microcopy, the RTL layout, and the two languages saying the same thing. The brand is spelled סוּפְּרִים in Hebrew (shuruk, shva) and Supreme in English; user-entered list and item names are never changed.
7. **Product judgement.** Does the list actually work one-handed in a supermarket? Is the agent handoff (copy the address, approve on a consent page that already knows which list you came from, then talk to the agent) as short as it can be?

## Known gaps at this commit

- The consent page is Hebrew only, while the app itself is bilingual.
- The share popup lists pending links and connected agents, not the people who have already joined the list.
- Which list the consent page pre-selects comes from the browser that has the app open. Approving on a different device falls back to the first list.
- The browser test `autocomplete ranks Bought above catalog and keeps typed text as an explicit choice` currently fails on stale copy expectations (the UI now shows a quantity next to an item that is already on the list). Treat it as a test bug, not a product bug.
- The OAuth rate limits are counted per client address in a database table. They have not been tested under distributed load.
- No independent security review has happened yet. This one is the first.

## How to report

For each finding: severity (blocker, major, minor), what you did, what happened, what you expected, and the file and line where the cause sits. Concrete over general: a specific path through the code is worth more than a category of concern. If something looks wrong but you could not confirm it locally, say so and say what would confirm it.
