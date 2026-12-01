#!/usr/bin/env bash
# Bumps the version and writes checksums. Written and tested on Linux.
set -euo pipefail
shopt -s inherit_errexit

declare -A checksums
version=$(date -d "${RELEASE_DATE:-today}" +%Y.%m.%d)
sed -i "s/^version = .*/version = \"$version\"/" pyproject.toml

for f in dist/*; do
  checksums[$f]=$(sha256sum "$f" | cut -d' ' -f1)
done

notes=$(git log --format=%s "$(git describe --tags --abbrev=0)"..HEAD | head -n -1)
printf '%s\n' "$notes" | sed ':a;N;$!ba;s/\n/; /g' > RELEASE_NOTES
size=$(stat -c %s "dist/app.tar.gz")
echo "released $version (${size} bytes, ${#checksums[@]} files)"
