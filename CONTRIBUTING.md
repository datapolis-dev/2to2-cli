# Contributing

Thank you for taking an interest in `2to2`.

## How this repository works

The code is developed in an internal repository. This repository receives one commit per release, a snapshot of the
CLI at that version, and builds the release binaries from it.

- **Issues are welcome**: bug reports, questions and ideas. Use the issue templates.
- **Security problems** go through private vulnerability reporting, not issues: see [SECURITY.md](SECURITY.md).
- **Pull requests are not merged.** The next release snapshot would overwrite them. You may still open one to show a
  change in code; if the team accepts the change, it is ported to the internal repository and arrives here with a
  release. A pull request may be closed without a merge even when its change is taken.

## Running the tests

You need Node 22 or newer. The CLI uses only Node's built-in modules, so there is nothing to install:

```sh
npm test
```

Run the CLI from the sources with Node:

```sh
node src/main.mjs --help
```

## Building the binaries

The binaries are compiled by [Bun](https://bun.sh). Install the version in `.bun-version` (the build script falls back
to `npx bun@<version>` when the `bun` on your `PATH` is a different one), then:

```sh
npm run build                                      # all five platforms, into dist/, with dist/SHA256SUMS
node build/build.mjs --target linux-x64            # one platform
node build/build.mjs --version 0.0.0-local         # another version number built in
```
