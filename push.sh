#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [[ $# -lt 1 ]]; then
  echo "Usage: ./push.sh <commit-message>"
  echo "Example: ./push.sh \"fix crawler scheduler\""
  exit 1
fi

message="$*"

if [[ -z "$(git status --porcelain)" ]]; then
  echo "Nothing to commit."
  exit 0
fi

git add -A
git commit -m "$message"
git push
echo "Pushed: $message"
