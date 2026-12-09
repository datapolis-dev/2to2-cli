#!/bin/sh
# Installs 2to2 on macOS and Linux:
#
#   curl -fsSL https://get.2to2.ai/install.sh | sh
#   curl -fsSL https://get.2to2.ai/install.sh | sh -s -- 1.2.3      (a given version instead of the latest)
#
# The binary goes to ~/.2to2/bin/2to2; no sudo is needed. The version comes from the first argument, else from
# TWOTOTWO_VERSION, else it is the latest one in the release manifest. TWOTOTWO_DIST_URL replaces the address the
# manifest is read from (https://get.2to2.ai).
#
# What it does: reads the manifest, and when ~/.2to2/bin/2to2 already is that version, stops there. Otherwise it
# downloads the binary next to the installed one, checks its SHA-256 against the manifest and that it runs, and only
# then moves it into place; any failure leaves an installed 2to2 as it was.
#
# PATH: when ~/.2to2/bin is not on PATH, one line marked "# 2to2" is added to ~/.profile (created if missing, read by
# login shells), to ~/.bashrc and ~/.bash_profile when they exist (bash reads those instead), and to ~/.zshrc when it
# exists or zsh is the login shell (zsh reads no ~/.profile). Running the script again adds nothing twice. Other
# shells (fish and others) are told what to add. A profile that cannot be written is reported, with the line to add by
# hand; the installation still succeeds.
#
# Plain POSIX sh: it runs under dash and busybox as well as bash and zsh. Downloads use curl, or wget without it.

set -eu

DEFAULT_DIST_URL="https://get.2to2.ai"
PATH_MARKER="# 2to2"

say() { printf '%s\n' "$*"; }
fail() {
	printf '2to2 was not installed: %s\n' "$*" >&2
	exit 1
}

detect_platform() {
	os=$(uname -s)
	arch=$(uname -m)
	case "$os" in
		Linux) os=linux ;;
		Darwin) os=darwin ;;
		*) fail "this script is for macOS and Linux, not $os. On Windows run: irm https://get.2to2.ai/install.ps1 | iex" ;;
	esac
	case "$arch" in
		x86_64 | amd64) arch=x64 ;;
		arm64 | aarch64) arch=arm64 ;;
		*) fail "2to2 is not released for the $arch processor." ;;
	esac
	# A shell translated by Rosetta reports x86_64 on an Apple silicon Mac; the native build is the right one.
	if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
		arch=arm64
	fi
	printf '%s-%s' "$os" "$arch"
}

# fetch_text <url>: the body on stdout.
fetch_text() {
	if command -v curl >/dev/null 2>&1; then
		curl -fsSL "$1"
	elif command -v wget >/dev/null 2>&1; then
		wget -qO- "$1"
	else
		fail "neither curl nor wget is installed."
	fi
}

# fetch_file <url> <file>: downloads with a progress bar.
fetch_file() {
	if command -v curl >/dev/null 2>&1; then
		curl -fL --progress-bar -o "$2" "$1"
	else
		wget -O "$2" "$1"
	fi
}

sha256_of() {
	if command -v sha256sum >/dev/null 2>&1; then
		sha256sum "$1" | cut -d ' ' -f 1
	elif command -v shasum >/dev/null 2>&1; then
		shasum -a 256 "$1" | cut -d ' ' -f 1
	else
		fail "neither sha256sum nor shasum is installed, so the download cannot be checked."
	fi
}

# manifest_field <flat manifest> <field> [<version> <platform>]: "latest", or a platform's "url" / "sha256" of a
# version. The manifest is JSON with every space and line break removed (no value in it contains one).
manifest_field() {
	printf '%s' "$1" | awk -v field="$2" -v version="${3:-}" -v platform="${4:-}" '
		function value_of(text, key,    start) {
			if (!match(text, "\"" key "\":\"[^\"]*\"")) return ""
			start = RSTART + length(key) + 4
			return substr(text, start, RSTART + RLENGTH - 1 - start)
		}
		{
			if (field == "latest") { print value_of($0, "latest"); exit }
			at = index($0, "\"versions\":{"); if (!at) exit
			text = substr($0, at + 12)
			at = index(text, "\"" version "\":{"); if (!at) exit
			text = substr(text, at + length(version) + 4)
			text = substr(text, 1, index(text, "}}"))
			at = index(text, "\"" platform "\":{"); if (!at) exit
			text = substr(text, at + length(platform) + 4)
			print value_of(substr(text, 1, index(text, "}")), field)
		}'
}

# The profile files to put the PATH line in, one per line.
profile_files() {
	printf '%s\n' "$HOME/.profile"
	for file in "$HOME/.bashrc" "$HOME/.bash_profile"; do
		if [ -f "$file" ]; then printf '%s\n' "$file"; fi
	done
	case "${SHELL:-}" in
		*/zsh) printf '%s\n' "$HOME/.zshrc" ;;
		*) if [ -f "$HOME/.zshrc" ]; then printf '%s\n' "$HOME/.zshrc"; fi ;;
	esac
}

# Adds the install folder to PATH in the shell profiles; says whether a new terminal is needed.
ensure_path() {
	case ":${PATH:-}:" in
		*":$install_dir:"*)
			say "Run 2to2 --help to start."
			return
			;;
	esac
	line="export PATH=\"\$HOME/.2to2/bin:\$PATH\" $PATH_MARKER"
	unwritable=""
	# A here-document rather than a pipe, so the loop runs in this shell and $unwritable outlives it.
	while IFS= read -r file; do
		if [ -f "$file" ] && grep -qF "$PATH_MARKER" "$file" 2>/dev/null; then continue; fi
		# The binary is in place already: a profile that cannot be written is reported, never a reason to fail.
		if { printf '\n%s\n' "$line" >>"$file"; } 2>/dev/null; then
			say "Added $install_dir to PATH in $file"
		else
			say "Could not add $install_dir to PATH in $file (it cannot be written)."
			unwritable=1
		fi
	done <<EOF
$(profile_files)
EOF
	say ""
	if [ -n "$unwritable" ]; then
		say "Add this line to your shell profile yourself:  export PATH=\"\$HOME/.2to2/bin:\$PATH\""
	fi
	say "Open a new terminal to use 2to2 (or run this in the current one:  export PATH=\"\$HOME/.2to2/bin:\$PATH\")."
	case "${SHELL:-}" in
		*/fish) say "fish reads none of these files: run  fish_add_path ~/.2to2/bin  once." ;;
	esac
}

main() {
	[ -n "${HOME:-}" ] || fail "HOME is not set."
	install_dir="$HOME/.2to2/bin"
	binary="$install_dir/2to2"
	dist_url="${TWOTOTWO_DIST_URL:-$DEFAULT_DIST_URL}"
	dist_url="${dist_url%/}"
	requested="${1:-${TWOTOTWO_VERSION:-}}"
	requested="${requested#v}"

	platform=$(detect_platform)
	manifest=$(fetch_text "$dist_url/manifest.json" | tr -d ' \t\r\n') || fail "cannot read $dist_url/manifest.json."
	[ -n "$manifest" ] || fail "$dist_url/manifest.json is empty."
	version="${requested:-$(manifest_field "$manifest" latest)}"
	[ -n "$version" ] || fail "$dist_url/manifest.json names no latest version."
	url=$(manifest_field "$manifest" url "$version" "$platform")
	expected=$(manifest_field "$manifest" sha256 "$version" "$platform")
	[ -n "$url" ] && [ -n "$expected" ] || fail "the release manifest has no 2to2 $version for $platform."

	installed=$("$binary" --version 2>/dev/null || true)
	if [ "$installed" = "$version" ]; then
		say "2to2 $version is already installed in $install_dir."
		ensure_path
		return
	fi

	unchanged="${installed:+ 2to2 $installed is unchanged.}"

	mkdir -p "$install_dir"
	download="$install_dir/.2to2.$$.download"
	trap 'rm -f "$download"' EXIT
	trap 'exit 130' INT TERM

	say "Downloading 2to2 $version for $platform..."
	fetch_file "$url" "$download" || fail "the download from $url failed.$unchanged"
	actual=$(sha256_of "$download")
	if [ "$actual" != "$expected" ]; then
		fail "the download's SHA-256 is $actual, the release lists $expected.$unchanged"
	fi
	chmod 755 "$download"
	runs=$("$download" --version 2>/dev/null || true)
	if [ "$runs" != "$version" ]; then
		reason="the downloaded 2to2 does not run on this system."
		# The Linux builds need glibc; musl systems such as Alpine cannot run them.
		if ls /lib/ld-musl-* >/dev/null 2>&1; then reason="$reason It is built for glibc, and this Linux uses musl."; fi
		fail "$reason$unchanged"
	fi
	mv -f "$download" "$binary"

	if [ -n "$installed" ]; then
		say "2to2 updated from $installed to $version in $install_dir."
	else
		say "2to2 $version installed in $install_dir."
	fi
	ensure_path
}

main "$@"
