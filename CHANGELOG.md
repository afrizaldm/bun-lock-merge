# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-19

### Added

- Structural three-way merge library, CLI, and Git merge driver for Bun's `bun.lock` JSONC file, including the `mergeLockfile` API and TypeScript declarations.
- Preservation of comments, exact formatting, key order, trailing commas, and line endings, with atomic package entries and arrays and fail-closed conflict markers.
- Deterministic pure merges with machine-readable conflict metadata and input issues, atomic `--output` writes, and fixed driver arguments `%O %A %B %L`.
- Support for the `bun.lock` shape written by Bun 1.4.5 and 1.5.0, including workspace `optionalPeers`.
- Zero runtime dependencies; ESM package for Node.js 20+ and Bun.

[Unreleased]: https://github.com/afrizaldm/bun-lock-merge/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/afrizaldm/bun-lock-merge/releases/tag/v0.1.0
