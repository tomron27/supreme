# Changelog

Notable changes to Supreme are documented here. Releases use [Semantic Versioning](https://semver.org/) and this file follows [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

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
