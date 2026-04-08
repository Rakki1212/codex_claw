#!/bin/zsh
set -euo pipefail

WORKDIR="/Users/bytedance/codex_claw/data/workspaces/im-demo"
LOGDIR="$WORKDIR/logs"

mkdir -p "$LOGDIR"
cd "$WORKDIR"

/usr/bin/env python3 "$WORKDIR/news_digest.py" --config "$WORKDIR/config.json" >> "$LOGDIR/run.log" 2>> "$LOGDIR/run.err"
