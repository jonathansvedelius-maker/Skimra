#!/bin/sh
# Installs or uninstalls Skimra on macOS and Linux without Rust or administrator rights.
#
# Examples:
#   sh install/install.sh --from ./dist/skimra-0.1.0-linux-x64.tar.gz
#   sh install/install.sh --from https://example.com/releases/v0.1.0
#   sh install/install.sh --uninstall
set -eu

MANIFEST=".skimra-installed"
FROM=""
CHECKSUMS=""
DIR="${XDG_BIN_HOME:-$HOME/.local/bin}"
UNINSTALL=0

usage() {
  cat <<'EOF'
Usage:
  sh install/install.sh --from <file|dir|url> [--checksums <file|url>] [--dir <folder>]
  sh install/install.sh --uninstall [--dir <folder>]
EOF
}

die() {
  printf '%s\n' "$1" >&2
  exit 1
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --from)
      [ "$#" -ge 2 ] || die "--from needs a value."
      FROM="$2"
      shift 2
      ;;
    --checksums)
      [ "$#" -ge 2 ] || die "--checksums needs a value."
      CHECKSUMS="$2"
      shift 2
      ;;
    --dir)
      [ "$#" -ge 2 ] || die "--dir needs a value."
      DIR="$2"
      shift 2
      ;;
    --uninstall)
      UNINSTALL=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die "Unknown option: $1"
      ;;
  esac
done

is_url() {
  case "$1" in
    https://*|http://localhost[:/]*|http://127.0.0.1[:/]*) return 0 ;;
    http://*) die "Use an address that begins with https. The list of checksums is only as safe as the way it comes." ;;
    *) return 1 ;;
  esac
}

download() {
  src="$1"
  dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --proto-redir =https "$src" -o "$dest" || die "Could not download $src."
  elif command -v wget >/dev/null 2>&1; then
    # wget has no setting for where it may be sent on to, so what it was told is read afterwards.
    LC_ALL=C wget -S -O "$dest" "$src" 2>"$TMP/wget.log" || die "Could not download $src."
    if grep -qi '^[[:space:]]*location:[[:space:]]*http://' "$TMP/wget.log"; then
      die "$src leads to an address without https. Nothing was installed."
    fi
  else
    die "Neither curl nor wget is installed."
  fi
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print tolower($1)}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print tolower($1)}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$1" | awk '{print tolower($NF)}'
  else
    die "Cannot compute SHA-256: install sha256sum, shasum, or openssl."
  fi
}

lookup_sum() {
  sums_file="$1"
  want_name="$2"
  awk -v name="$want_name" '
    /^[[:space:]]*$/ || /^[[:space:]]*#/ { next }
    {
      sum = tolower($1)
      file = $2
      sub(/^\*/, "", file)
      # Not {64}: the awk of Debian and Ubuntu does not know it.
      if (length(sum) != 64 || sum !~ /^[0-9a-f]+$/ || file ~ /[\/\\]/) {
        bad = 1
        exit 2
      }
      if (file == name) {
        print sum
        found = 1
        exit 0
      }
    }
    END {
      if (bad) exit 2
      if (!found) exit 1
    }
  ' "$sums_file"
}

find_platform_archive() {
  sums_file="$1"
  tag="$2"
  awk -v pat="^skimra-.*-${tag}\\.tar\\.gz$" '
    /^[[:space:]]*$/ || /^[[:space:]]*#/ { next }
    {
      file = $2
      sub(/^\*/, "", file)
      if (file ~ pat) {
        count++
        match_file = file
      }
    }
    END {
      if (count == 1) print match_file
      else exit 1
    }
  ' "$sums_file"
}

check_node24() {
  os_name="$1"
  if ! command -v node >/dev/null 2>&1; then
    printf '\nNode 24 is not installed.\n'
    printf 'Skimra needs Node 24 to run apps (skimra dev and skimra run).\n'
    printf 'Download Node 24 from https://nodejs.org/'
    if [ "$os_name" = "macos" ]; then
      printf ' or run: brew install node@24\n'
    else
      printf ' or install Node 24 with your package manager.\n'
    fi
    return
  fi
  ver=$(node -v 2>/dev/null || true)
  major=$(printf '%s' "$ver" | sed -n 's/^v\([0-9][0-9]*\)\..*/\1/p')
  if [ -z "$major" ] || [ "$major" -lt 24 ]; then
    printf '\nFound Node %s, but Skimra needs Node 24 or newer to run apps.\n' "${ver:-unknown}"
    printf 'Download Node 24 from https://nodejs.org/'
    if [ "$os_name" = "macos" ]; then
      printf ' or run: brew install node@24\n'
    else
      printf ' or upgrade Node with your package manager.\n'
    fi
  fi
}

do_uninstall() {
  manifest_path="$DIR/$MANIFEST"
  [ -f "$manifest_path" ] || die "No Skimra install manifest found in $DIR. Nothing was removed."

  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      file=*)
        name=${line#file=}
        case "$name" in
          skimra|geist-OFL.txt|skimra-LICENSE.txt|skimra-NOTICE.txt)
            rm -f "$DIR/$name"
            ;;
          *)
            die "Refusing to remove unexpected manifest entry: $name"
            ;;
        esac
        ;;
    esac
  done < "$manifest_path"

  rm -f "$manifest_path"
  rmdir "$DIR" 2>/dev/null || true
  printf 'Removed Skimra from %s.\n' "$DIR"
}

if [ "$UNINSTALL" -eq 1 ]; then
  do_uninstall
  exit 0
fi

[ -n "$FROM" ] || die "Give a local file, a folder, or an address with --from, or pass --uninstall."

case "$(uname -s)" in
  Darwin) OS="macos" ;;
  Linux) OS="linux" ;;
  *) die "Unsupported system: $(uname -s)" ;;
esac

case "$(uname -m)" in
  x86_64|amd64) ARCH="x64" ;;
  arm64|aarch64) ARCH="arm64" ;;
  *) die "Unsupported architecture: $(uname -m)" ;;
esac

TMP=$(mktemp -d "${TMPDIR:-/tmp}/skimra-install.XXXXXX")
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT INT TERM

SUMS_LOCAL="$TMP/SHA256SUMS.txt"
ARCHIVE_LOCAL=""
ARCHIVE_NAME=""

if is_url "$FROM"; then
  case "$FROM" in
    *.tar.gz)
      clean_url=${FROM%%\?*}
      ARCHIVE_NAME=${clean_url##*/}
      BASE_URL=${clean_url%/*}
      SUMS_SRC=${CHECKSUMS:-"$BASE_URL/SHA256SUMS.txt"}
      if is_url "$SUMS_SRC"; then download "$SUMS_SRC" "$SUMS_LOCAL"; else cp "$SUMS_SRC" "$SUMS_LOCAL"; fi
      ARCHIVE_LOCAL="$TMP/$ARCHIVE_NAME"
      download "$FROM" "$ARCHIVE_LOCAL"
      ;;
    *)
      BASE_URL=${FROM%/}
      SUMS_SRC=${CHECKSUMS:-"$BASE_URL/SHA256SUMS.txt"}
      if is_url "$SUMS_SRC"; then download "$SUMS_SRC" "$SUMS_LOCAL"; else cp "$SUMS_SRC" "$SUMS_LOCAL"; fi
      ARCHIVE_NAME=$(find_platform_archive "$SUMS_LOCAL" "$OS-$ARCH") \
        || die "Could not find a unique $OS-$ARCH archive in SHA256SUMS.txt."
      ARCHIVE_LOCAL="$TMP/$ARCHIVE_NAME"
      download "$BASE_URL/$ARCHIVE_NAME" "$ARCHIVE_LOCAL"
      ;;
  esac
else
  [ -e "$FROM" ] || die "Cannot find $FROM."
  if [ -d "$FROM" ]; then
    SUMS_SRC=${CHECKSUMS:-"$FROM/SHA256SUMS.txt"}
    [ -f "$SUMS_SRC" ] || die "Cannot find checksum list at $SUMS_SRC."
    cp "$SUMS_SRC" "$SUMS_LOCAL"
    ARCHIVE_NAME=$(find_platform_archive "$SUMS_LOCAL" "$OS-$ARCH") \
      || die "Could not find a unique $OS-$ARCH archive in $SUMS_SRC."
    ARCHIVE_LOCAL="$FROM/$ARCHIVE_NAME"
    [ -f "$ARCHIVE_LOCAL" ] || die "Cannot find archive $ARCHIVE_LOCAL."
  else
    ARCHIVE_LOCAL="$FROM"
    ARCHIVE_NAME=$(basename "$FROM")
    SUMS_SRC=${CHECKSUMS:-"$(dirname "$FROM")/SHA256SUMS.txt"}
    [ -f "$SUMS_SRC" ] || die "Cannot find checksum list at $SUMS_SRC."
    cp "$SUMS_SRC" "$SUMS_LOCAL"
  fi
fi

EXPECTED=$(lookup_sum "$SUMS_LOCAL" "$ARCHIVE_NAME") \
  || die "No valid SHA-256 entry for $ARCHIVE_NAME in SHA256SUMS.txt. Nothing was installed."
ACTUAL=$(sha256_file "$ARCHIVE_LOCAL")
if [ "$ACTUAL" != "$EXPECTED" ]; then
  printf 'SHA-256 mismatch for %s.\n  expected: %s\n  actual:   %s\nNothing was installed.\n' \
    "$ARCHIVE_NAME" "$EXPECTED" "$ACTUAL" >&2
  exit 1
fi

EXTRACT="$TMP/extract"
mkdir -p "$EXTRACT"
tar -xzf "$ARCHIVE_LOCAL" -C "$EXTRACT"
[ -f "$EXTRACT/skimra" ] || die "Archive does not contain skimra. Nothing was installed."

mkdir -p "$DIR"
cp "$EXTRACT/skimra" "$DIR/skimra"
chmod 755 "$DIR/skimra"

{
  printf 'version=1\n'
  printf 'file=skimra\n'
  for name in geist-OFL.txt skimra-LICENSE.txt skimra-NOTICE.txt; do
    if [ -f "$EXTRACT/$name" ]; then
      cp "$EXTRACT/$name" "$DIR/$name"
      chmod 644 "$DIR/$name"
      printf 'file=%s\n' "$name"
    fi
  done
} > "$DIR/$MANIFEST"

printf 'Installed Skimra to %s.\n' "$DIR"
case ":${PATH:-}:" in
  *":$DIR:"*) ;;
  *)
    printf 'Add %s to your PATH to run skimra:\n  export PATH="%s:$PATH"\n' "$DIR" "$DIR"
    ;;
esac
check_node24 "$OS"
