#!/usr/bin/env sh
set -eu

TARGET_DIR="${TARGET_DIR:-vendor/git-annex}"
TARGET_FILE="${TARGET_DIR}/git-annex-standalone-amd64.tar.gz"
SOURCE_URL="${GIT_ANNEX_STANDALONE_URL:-https://downloads.kitenet.net/git-annex/linux/current/git-annex-standalone-amd64.tar.gz}"
CURL_INSECURE="${GIT_ANNEX_DOWNLOAD_INSECURE:-true}"

mkdir -p "$TARGET_DIR"

echo "Downloading git-annex standalone package..."
echo "Source: $SOURCE_URL"
echo "Target: $TARGET_FILE"

if [ "$CURL_INSECURE" = "true" ]; then
  curl -fLk --progress-bar "$SOURCE_URL" -o "$TARGET_FILE"
else
  curl -fL --progress-bar "$SOURCE_URL" -o "$TARGET_FILE"
fi

echo "Saved to $TARGET_FILE"
