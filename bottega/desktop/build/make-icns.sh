#!/usr/bin/env bash
# icon.png -> icon.icns, at every size macOS asks for.
#
# `iconutil` is the platform's own packer and it is strict: the iconset must be
# named `*.iconset` and hold exactly these files. Nothing here is a third-party
# tool — `sips` and `iconutil` ship with macOS.
set -euo pipefail
cd "$(dirname "$0")"

[ -f icon.png ] || { echo "icon.png missing — run: electron build/make-icon.js" >&2; exit 1; }

rm -rf icon.iconset
mkdir icon.iconset

# name                    pixels
sizes="16 32 32 64 128 256 256 512 512 1024"
names="icon_16x16 icon_16x16@2x icon_32x32 icon_32x32@2x icon_128x128 icon_128x128@2x icon_256x256 icon_256x256@2x icon_512x512 icon_512x512@2x"

set -- $sizes
for name in $names; do
	sips -z "$1" "$1" icon.png --out "icon.iconset/${name}.png" >/dev/null
	shift
done

iconutil --convert icns icon.iconset --output icon.icns
rm -rf icon.iconset
echo "wrote $(pwd)/icon.icns"
