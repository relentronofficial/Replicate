#!/usr/bin/env bash
# VM startup script (Debian 12 on Compute Engine), run on every boot. Installs Docker once, reads
# the compose files and settings from instance metadata and the secrets from Secret Manager, then
# starts the stack. The deploy workflow updates the metadata and resets the VM to roll out.
set -euo pipefail
exec > >(tee -a /var/log/replicut-startup.log) 2>&1
echo "== replicut startup $(date -Is)"

md() {
  curl -sf -H 'Metadata-Flavor: Google' "http://metadata.google.internal/computeMetadata/v1/$1"
}
attr() { md "instance/attributes/$1"; }

if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  apt-get update -q
  apt-get install -yq ca-certificates curl gnupg
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -yq docker-ce docker-ce-cli containerd.io docker-compose-plugin
fi

mkdir -p /opt/replicut
cd /opt/replicut
attr compose-base > docker-compose.yml
attr compose-gcp > compose.gcp.yml
attr caddyfile > Caddyfile

REGISTRY=$(attr registry)
TAG=$(attr image-tag)
ASR_MODEL=$(attr asr-model || echo small)
IP=$(md instance/network-interfaces/0/access-configs/0/external-ip)
SITE="${IP//./-}.sslip.io"

gcloud auth configure-docker "${REGISTRY%%/*}" --quiet
secret() { gcloud secrets versions access latest --secret="$1"; }
OPENROUTER_API_KEY=$(secret replicut-openrouter-api-key)
APP_PASSWORD=$(secret replicut-app-password)
FAL_KEY=$(secret replicut-fal-key 2>/dev/null || true)
AUDD_API_TOKEN=$(secret replicut-audd-token 2>/dev/null || true)
HASH=$(docker run --rm caddy:2.10 caddy hash-password --plaintext "$APP_PASSWORD")

# .env: compose interpolates `$` inside values, so bcrypt hashes are written with `$$`.
umask 077
cat > .env <<ENV
REGISTRY=${REGISTRY}
TAG=${TAG}
SITE_ADDRESS=${SITE}
PUBLIC_URL=https://${SITE}
APP_USER=replicut
APP_PASSWORD_HASH=${HASH//\$/\$\$}
OPENROUTER_API_KEY=${OPENROUTER_API_KEY}
FAL_KEY=${FAL_KEY}
AUDD_API_TOKEN=${AUDD_API_TOKEN}
ASR_PROVIDER=openrouter
ASR_MODEL=${ASR_MODEL}
ENV

compose=(docker compose -f docker-compose.yml -f compose.gcp.yml)
"${compose[@]}" pull --quiet
# The analyzer runs as uid 10001; volumes created before its image owned the cache dir are root's.
docker volume create replicut_asrmodels >/dev/null
docker run --rm --user 0 --entrypoint chown -v replicut_asrmodels:/cache \
  "${REGISTRY}/analyze:${TAG}" -R 10001:10001 /cache
"${compose[@]}" up -d --no-build --remove-orphans --wait || "${compose[@]}" ps
docker image prune -f >/dev/null
echo "== replicut up at https://${SITE} ($(date -Is))"
