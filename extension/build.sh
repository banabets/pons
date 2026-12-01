#!/bin/sh
# Rebuilds the two extension zips from extension/:
#   downloads/pons-pays-extension.zip  -> served on ponspays.xyz/extension (folder inside, for "Load unpacked")
#   pons-pays-extension.zip            -> Chrome Web Store upload (manifest at the root; git-ignored)
set -e
cd "$(dirname "$0")/.."
FILES="manifest.json background.js content.js popup.html popup.js icons"
TMP=$(mktemp -d)
mkdir -p "$TMP/pons-pays-extension" downloads
(cd extension && cp -R $FILES "$TMP/pons-pays-extension/")
rm -f downloads/pons-pays-extension.zip pons-pays-extension.zip
(cd "$TMP" && zip -qrX "$OLDPWD/downloads/pons-pays-extension.zip" pons-pays-extension)
(cd "$TMP/pons-pays-extension" && zip -qrX "$OLDPWD/pons-pays-extension.zip" .)
rm -rf "$TMP"
echo "built downloads/pons-pays-extension.zip and pons-pays-extension.zip"
