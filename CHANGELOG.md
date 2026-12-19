# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.1] - 2026-12-19

### Added

- npm version, CI status, and MIT license badges in the README, with direct links to the npm package page and `CHANGELOG.md`.
- Complete JSDoc documentation for the public library API and all result, conflict, and issue properties.
- Version synchronization tests comparing `package.json`, the exported `VERSION`, and CLI `--version`.
- `CHANGELOG.md` with release history in Keep a Changelog format.

### Changed

- Replaced internal release-checklist wording in the README with user-focused package information and removed tarball and publish-hook details.
- Rewrote the Git merge driver `%P` warning as a general security note.

### Security

- Clarified that Git expands driver placeholders through the shell and that a fifth pathname argument or `%P` placeholder must not be used.

## [0.1.0] - 2026-12-19

### Added

- Structural three-way merge library, CLI, and Git merge driver for Bun's `bun.lock` JSONC file, including the `mergeLockfile` API and TypeScript declarations.
- Preservation of comments, exact formatting, key order, trailing commas, and line endings, with atomic package entries and arrays and fail-closed conflict markers.
- Deterministic pure merges with machine-readable conflict metadata and input issues, atomic `--output` writes, and fixed driver arguments `%O %A %B %L`.
- Support for the `bun.lock` shape written by Bun 1.4.5 and 1.5.0, including workspace `optionalPeers`.
- Zero runtime dependencies; ESM package for Node.js 20+ and Bun.

[Unreleased]: https://github.com/afrizaldm/bun-lock-merge/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/afrizaldm/bun-lock-merge/releases/tag/v0.1.1
[0.1.0]: https://github.com/afrizaldm/bun-lock-merge/releases/tag/v0.1.0
