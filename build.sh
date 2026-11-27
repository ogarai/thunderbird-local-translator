#!/bin/sh
# Package the Thunderbird add-on as dist/local-translator.xpi
set -e
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$here/dist"
rm -f "$here/dist/local-translator.xpi"
cd "$here/extension" && zip -qr -X "$here/dist/local-translator.xpi" . -x '*.DS_Store'
echo "$here/dist/local-translator.xpi"
