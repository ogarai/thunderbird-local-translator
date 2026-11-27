#!/bin/sh
# Install the local MT server as a systemd user service and download models.
# Usage: ./install-server.sh [--to en[,es...]] lang ...
#   ./install-server.sh es fr de             Spanish, French, German -> English
#   ./install-server.sh --to en,es de fr     ... -> English and Spanish
# Only the models needed for those directions are downloaded (others go through English).
set -e
here=$(cd "$(dirname "$0")" && pwd)
if [ $# -eq 0 ]; then set -- es; fi
"$here/server/ltserver.py" install "$@"
mkdir -p ~/.config/systemd/user
sed "s|@LTSERVER@|$here/server/ltserver.py|" "$here/server/local-translator.service" \
  > ~/.config/systemd/user/local-translator.service
systemctl --user daemon-reload
systemctl --user enable --now local-translator.service
systemctl --user restart local-translator.service
echo "Server running on http://127.0.0.1:5005"
