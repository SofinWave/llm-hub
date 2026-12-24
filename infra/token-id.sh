#!/usr/bin/env bash
# Prints the id of CLOUDFLARE_API_TOKEN, which is its R2 access key id.

set -euo pipefail

# The header goes through stdin so the token stays out of the process list.
if ! reply=$(printf 'Authorization: Bearer %s\n' "$CLOUDFLARE_API_TOKEN" |
  curl -fsS -m 20 -H @- https://api.cloudflare.com/client/v4/user/tokens/verify); then
  echo "Cloudflare did not accept CLOUDFLARE_API_TOKEN" >&2
  exit 1
fi
jq -rj .result.id <<<"$reply"
