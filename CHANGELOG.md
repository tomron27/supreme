# Changelog

Notable changes to Supreme are documented here. Releases use [Semantic Versioning](https://semver.org/) and this file follows [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

### Added

- OAuth 2.1 for the MCP endpoint: dynamic client registration, PKCE, a consent page that picks the list and the Editor or Reader role, and token refresh. An approval mints one ordinary per-list agent key, so the share popup still revokes it. Documented in `docs/mcp.md`.
- A Model Context Protocol endpoint at `POST /api/mcp` so any MCP-capable agent can read and change a list with the same per-list key, permission checks and limits as the REST API. Documented in `docs/mcp.md`.
- The agent API accepts a note when it adds an item, and an edit may change only the note, only the quantity and unit, or only the name instead of restating all three. The 160-character limit and every existing permission scope are unchanged.

### Changed

- The share popup has one place to connect an agent: the "Connect an agent" section with the MCP address, and the link it copies is for sharing the list with a person. Clients without OAuth support still connect with a share link, as the guide describes.

- Mirror the list header layout between Hebrew and English without flipping the wordmark or icon artwork.
- Center text and actions in popup dialogs and add a top-left back arrow without changing the confirmation choices.
- Open New List in a modal without leaving the current list or empty-list view.
- Update the Hebrew subtitle in the share popup and let users close it by tapping or clicking outside.

### Removed

- The agent REST API. Every `/api/v1` agent route, including the share-link key exchange, answers `410 Gone` and points at `/api/mcp`. Agents connect and work only through the Model Context Protocol now; existing keys are not revoked and keep working at the MCP endpoint. The OpenAPI document and the REST guide are gone with it.

- Remove the inline About section from the New List form without changing the main-menu About dialog.
- Remove the user-facing error log and its download/clear controls. Existing server diagnostics are unchanged.

## [0.4.5] - 2026-12-26

### Changed

- Give Cancel and Delete equal visual weight in the list deletion confirmation while retaining distinct colors and safe keyboard focus.

## [0.4.4] - 2026-12-26

### Removed

- Remove the optional cold-start splash and its timer. The normal loading state leads directly into sign-in or the list.

## [0.4.3] - 2026-12-26

### Changed

- Restore flat dropdown rows and the previous category sort control. Keep button alignment and hierarchy changes inside popup dialogs.

## [0.4.2] - 2026-12-26

### Changed

- Align app buttons around a shared green style, with distinct primary, secondary, selected and destructive actions. Preserve Google button branding and checklist gesture behavior.

## [0.4.1] - 2026-12-26

### Changed

- About is a separate main-menu action and uses the full green artwork from the GitHub README.
- Account settings shows only Invite a friend. Previously issued links still work.

## [0.4.0] - 2026-12-26

### Added

- Pilot: one single-use, app-only friend invitation per member. Sharing a list remains separate.
- Google invitation screens explain full registration capacity, unavailable links and temporary sign-in limits. Existing accounts can still sign in.
- Added About with the full logo, GitHub link and credits to Instinct and tomron27.

### Removed

- Removed the tap-test diagnostic. Normal tap and hold behavior and regular diagnostics remain.

## [0.3.8] - 2026-12-26

### Changed

- Use the approved vocalized Hebrew brand spelling in the Hebrew browser title and documentation. The English name and wordmark are unchanged.

## [0.3.7] - 2026-12-26

### Fixed

- Reused the logo’s green check in the shopping list’s purchase control, the empty basket illustration and the list-deleted confirmation.
- Matched the agent setup page and iOS Home Screen to the existing app, browser and Android icons.

## [0.3.6] - 2026-12-26

### Changed

- Shortened the regular sign-in heading in Hebrew and English. Invitations are unchanged.

## [0.3.5] - 2026-12-26

### Fixed

- Keep the full border of the Google sign-in button visible on invitation screens.

## [0.3.4] - 2026-12-26

### Changed

- The list invite screen shows the Google sign-in button without repeated instructions. Error and retry messages still appear when needed.

## [0.3.3] - 2026-12-26

### Changed

- Moved list rename into the list toolbar as a pencil button for owners. Tightened spacing and icons without shrinking touch targets.

## [0.3.2] - 2026-12-26

### Added

- The Hebrew and English Supreme taglines now appear on sign-in and at the top of the README.
- The logo and tagline can appear while the app starts, with no added delay once the app is ready.

## [0.3.1] - 2026-12-26

### Fixed

- App and list invitations can still open when the browser blocks URL cleanup. If browser storage is unavailable, the invite survives a reload.
- Show a message if the browser cannot start Google sign-in instead of leaving the invite screen blank.

### Changed

- Shortened Hebrew and English app text, including sharing, list creation, exporting, sign-in, categories, and status messages.
- The share dialog keeps one short line for people and agents. The copy confirmation shows only “Link copied”.

## [0.3.0] - 2026-12-26

### Added

- A single role-based list share link can be redeemed once, either by a person in the app or by an AI agent. The share popup can cancel unused links and disconnect agents.

### Removed

- The separate agent connection area and the access-level badge under the list name. Existing agent credentials still work and can be managed in the share popup.

## [0.2.0] - 2026-12-26

### Added

- The app version is visible in the list actions (⋯) menu and on the sign-in screen.
- Added a release workflow to bump the app version, publish release notes, and catch a mismatched package, lockfile, or changelog during a build.

## [0.1.0] - 2026-12-26

This was the package version before release tracking. These changes shipped in separate updates under that one version.

### Added

- Owner, Editor, and Reader roles for shared lists. Editors can change items, share onward, and export. Only the human owner can rename or delete a list. New agent connections default to Editor; Reader is optional and older credentials keep their original permissions.

### Changed

- Shared lists now check for changes without downloading the whole list when it is unchanged. Reconnect, pending edits, and access checks still work.
- Raised the account cap to 1,000 while keeping registration invite-only.

### Fixed

- Gave the list-picker arrow more space next to the list name on mobile in Hebrew.
