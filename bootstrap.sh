#!/usr/bin/env bash
set -euo pipefail

ORG="${1:-}"
NAME="${2:-}"
if [[ -z "$ORG" || -z "$NAME" ]]; then
  echo "Usage: $0 <org> <repo-name>"
  exit 1
fi

if ! command -v gh >/dev/null 2>&1; then
  echo "GitHub CLI (gh) not found. Install from https://cli.github.com/"
  exit 1
fi

if ! gh auth status >/dev/null 2>&1; then
  echo "You must authenticate gh first: gh auth login"
  exit 1
fi

git init -q
git checkout -b main >/dev/null 2>&1 || git switch -c main
git add .
git commit -m "init: chat max-smooth shell" -q

gh repo create "${ORG}/${NAME}" --source=. --public --push --remote=origin

echo "✅ Created and pushed https://github.com/${ORG}/${NAME}"
