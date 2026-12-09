# Changelog

Every release has a section headed by its version alone (`## 1.2.3`), newest first. The release notes on GitHub are
that section's text.

## 1.0.1

- **AI Creator sessions for an app's Contributors and the organization's Owners:** the portal no longer keeps external
  sessions to super-admins, and the messages follow it. A refused session or connection code says the account may
  not build the app; a token the portal will not issue says the account is not an active member of the workspace.
  `--token` takes a personal access token of yours. Commands, options and exit codes are unchanged.

## 1.0.0

The first release of `2to2`, the command line of the 2to2 platform.

- **AI Creator sessions with Claude Code** (for the platform's super-admins):
  - `2to2 ai-creator claude connect <code>` starts a session from a connection code copied in the portal, asking
    nothing; `--model` picks the Claude model.
  - `2to2 ai-creator claude start` is the guided start: sign in to the portal, pick the tenant, app and agent. It
    issues the session's access token and revokes it when the session ends.
  - `2to2 ai-creator claude run` starts a session with everything given on the command line.
  - `2to2 ai-creator claude doctor` checks that Claude Code is installed and signed in.
- **`2to2 doctor`** checks this machine: the CLI version and the latest release, every provider, and with
  `--portal <url>` whether this version suits that portal.
- **`2to2 upgrade`** replaces the installed binary with the latest release, after checking its SHA-256.
- **Version check:** a session does not start when the portal needs a newer CLI (exit code `5`).
- **Install with one line** from `https://get.2to2.ai` (sh and PowerShell), into `~/.2to2/bin`, without
  administrator rights; a given version can be installed instead of the latest.
- **Builds** for Windows x64, macOS arm64 and x64, Linux x64 and arm64 (glibc), each with a GitHub build provenance
  attestation and listed in `SHA256SUMS`.
- **Exit codes** `0`, `1`, `2`, `3`, `4`, `5` and `130`, documented in the README; they keep their meaning in later
  versions.
- **Configuration** in `~/.2to2/config.json`; choices remembered by the earlier session scripts are taken over on the
  first run.
