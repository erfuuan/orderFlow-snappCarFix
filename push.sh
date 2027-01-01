#!/bin/bash

set -e

read -rp "Commit message: " message

if [[ -z "${message//[[:space:]]/}" ]]; then
    echo "Commit message cannot be empty."
    exit 1
fi

git add .
git commit -m "$message"
git push

echo "Successfully pushed!"