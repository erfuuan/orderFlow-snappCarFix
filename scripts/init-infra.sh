#!/usr/bin/env bash
# Prepares the shared Docker network, volumes and local .env. Safe to run repeatedly.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NETWORK="orderflow-network"
VOLUMES=(orderflow-postgres-data orderflow-redis-data orderflow-rabbitmq-data)

if ! docker info >/dev/null 2>&1; then
  echo "Docker is not running or not reachable." >&2
  exit 1
fi

if docker network inspect "$NETWORK" >/dev/null 2>&1; then
  echo "Network $NETWORK already exists"
else
  # Compose creates the network with project labels. An unlabeled network blocks infra:up.
  echo "Network $NETWORK is absent; Docker Compose will create it"
fi

for volume in "${VOLUMES[@]}"; do
  if docker volume inspect "$volume" >/dev/null 2>&1; then
    echo "Volume $volume already exists"
  else
    docker volume create "$volume" >/dev/null
    echo "Created volume $volume"
  fi
done

if [ -f "$ROOT_DIR/.env" ]; then
  echo ".env already exists"
else
  (
    umask 077
    while IFS= read -r line || [ -n "$line" ]; do
      if [[ "$line" == *_PASSWORD=change-me ]]; then
        line="${line%%=*}=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
      fi
      if [[ "$line" == "JWT_SECRET=" || "$line" == "JWT_SECRET=change-me" ]]; then
        line="JWT_SECRET=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
      fi
      printf '%s\n' "$line"
    done < "$ROOT_DIR/.env.example" > "$ROOT_DIR/.env"
  )
  echo "Created .env with generated passwords"
fi
