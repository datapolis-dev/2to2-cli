# 2to2

`2to2` is the command line of the 2to2 platform: one self-contained executable for Windows, macOS and Linux, with
nothing else to install to run it.

Version 1 does one thing: it runs **AI Creator sessions** on your own machine. The portal's AI Creator chat sends
its turns to a session that runs Claude Code on your own Claude account, and `2to2` starts and keeps that session.
A session is open to whoever may build the app: its Contributors and the organization's Owners. Anybody can install
`2to2`, but the portal accepts a session only from them. More commands will come in later versions.

## Install

macOS and Linux:

```sh
curl -fsSL https://get.2to2.ai/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://get.2to2.ai/install.ps1 | iex
```

The installer picks the build for your system and processor, checks its SHA-256 against the release manifest, and
puts it in `~/.2to2/bin` (Windows: `%USERPROFILE%\.2to2\bin`). It needs no `sudo` and no administrator rights. When
that folder is not on your `PATH` yet, the installer adds it (shell profiles on macOS and Linux, the user `PATH` on
Windows) and tells you to open a new terminal. Running it again when the latest version is installed downloads
nothing.

To install a given version instead of the latest one:

```sh
curl -fsSL https://get.2to2.ai/install.sh | sh -s -- 1.0.0
curl -fsSL https://get.2to2.ai/install.sh | TWOTOTWO_VERSION=1.0.0 sh
```

```powershell
& ([scriptblock]::Create((irm https://get.2to2.ai/install.ps1))) 1.0.0
$env:TWOTOTWO_VERSION = '1.0.0'; irm https://get.2to2.ai/install.ps1 | iex
```

### Requirements and limits

- **Claude Code**, installed and signed in, for the AI Creator commands. `2to2 doctor` tells you what is missing
  and how to fix it.
- **Linux:** the builds need glibc. Distributions based on musl, such as Alpine, are not supported; the installer
  stops with a message and installs nothing.
- **Windows on ARM** runs the x64 build under emulation; there is no native ARM64 build yet.
- **The binaries are not code-signed or notarized yet.** On macOS, Gatekeeper may refuse a binary you downloaded
  with a browser; `xattr -d com.apple.quarantine ~/.2to2/bin/2to2` lifts that (the install script downloads with
  `curl`, which does not set the flag). On Windows, SmartScreen may warn about an unknown publisher. Until the
  binaries are signed, the way to check one is its attestation and checksum (see
  [Verify a binary](#verify-a-binary)).

## Commands

```
2to2 ai-creator claude connect <dpsc_…> [--model <model>]   Start from a connection code copied in the portal.
2to2 ai-creator claude start                                Guided start: sign in, pick tenant, app and agent.
2to2 ai-creator claude run [options]                        Start with everything given on the command line.
2to2 ai-creator claude doctor                               Check that Claude Code is installed and signed in.
2to2 doctor [--portal <url>]                                Check this machine, and whether this 2to2 suits a portal.
2to2 upgrade                                                Replace this 2to2 with the latest version.
2to2 --version
2to2 --help                                                 Every command has its own --help.
```

The provider (`claude`) is always named: when another provider comes, it gets its own commands next to it, and no
existing command changes its meaning.

The usual way in is the portal: **AI Creator → Connect Claude Code** shows a ready `2to2 ai-creator claude connect …`
line for your shell, with the install line under it. Paste it in a terminal, in any folder. The session runs until
you press Ctrl+C or close the window.

Before a session starts, `2to2` asks the portal which CLI versions it works with. When this one is too old, it stops
and tells you to run `2to2 upgrade`.

### Exit codes

Every command ends with one of these codes. They are part of the contract: a code keeps its meaning from one version
to the next.

| Code | Meaning |
|---|---|
| `0` | success |
| `1` | error (anything not listed below) |
| `2` | wrong usage: an unknown command, provider, action or option, or a missing argument |
| `3` | something this machine needs is missing (Claude Code not installed or not signed in) |
| `4` | the connection code is unreadable, or the portal refuses it when the session starts |
| `5` | this 2to2 is too old for the portal |
| `130` | stopped by the user (Ctrl+C, or the terminal window closed) |

### Configuration

`~/.2to2/config.json` (Windows: `%USERPROFILE%\.2to2\config.json`) keeps the guided start's choices for next time:
the portal address, your e-mail address, the tenant, app and agent you picked. It never holds a password or an access
token.

## Upgrade

```sh
2to2 upgrade
```

It reads the release manifest, downloads the latest build next to the installed one, checks its SHA-256, and only
then puts it in place; a failed download or a wrong checksum leaves the installed binary as it was. On Windows the
running `2to2.exe` is renamed to `2to2.exe.old` to make room and is removed on the next start. Running the install
line again does the same.

## Verify a binary

Every release on this repository's [Releases](https://github.com/datapolis-dev/2to2-cli/releases) page has the five
binaries, a `SHA256SUMS` file, and an attestation for each binary.

The attestation proves that the file was built by this repository's release workflow from the release commit. With
the [GitHub CLI](https://cli.github.com/):

```sh
gh attestation verify 2to2-linux-x64 --repo datapolis-dev/2to2-cli
```

The checksum proves that the file is the one released. On Linux, in the folder with the downloaded binaries and
`SHA256SUMS`:

```sh
sha256sum --ignore-missing -c SHA256SUMS
```

On macOS check one file with `grep ' 2to2-darwin-arm64$' SHA256SUMS | shasum -a 256 -c`; on Windows compare
`(Get-FileHash 2to2-windows-x64.exe -Algorithm SHA256).Hash` with the line for that file in `SHA256SUMS`.

The installed binary is the same file under another name (`2to2`, `2to2.exe`), so you can verify it in place:

```sh
gh attestation verify ~/.2to2/bin/2to2 --repo datapolis-dev/2to2-cli
```

## Where the code comes from

The code is developed in an internal repository and published here as one commit per release: a snapshot of the CLI
at that version, committed as "Release vX.Y.Z" by the release automation and tagged `vX.Y.Z`. The binaries are not
uploaded from elsewhere: GitHub Actions in this repository builds them from the release commit, and the attestations
point at that commit and workflow. Building it yourself needs [Bun](https://bun.sh) (the version in `.bun-version`)
and Node 22 or newer; see [CONTRIBUTING.md](CONTRIBUTING.md).

## Privacy

`2to2` sends no telemetry. It connects only to:

- the portal you point it at (with a connection code, `--portal`/`--api`, or the guided start) and its API;
- `get.2to2.ai` and this repository's releases, for the release manifest and downloads (`2to2 upgrade`,
  `2to2 doctor`);
- Claude Code on your machine, which it starts for the session; Claude Code connects to Anthropic on your account.

Access tokens and passwords are not written to the configuration file or to the output.

## Security

Please report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE).
