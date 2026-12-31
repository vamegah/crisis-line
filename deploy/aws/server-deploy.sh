#!/bin/bash
# Runs ON the EC2 server, sent by .github/workflows/deploy.yml through SSM Run Command
# (decision 0015). Usage: server-deploy.sh IMAGE_URI DOMAIN STACK REGION
# - Settings come from SSM Parameter Store /STACK/app/* into a root-only env file.
# - The new image starts only after the old one stops; if /readyz fails, the previous image is
#   started again and the script fails.
# - Caddy terminates HTTPS with an automatic Let's Encrypt certificate for DOMAIN.
# Never prints setting values.
set -euo pipefail
IMAGE="$1"; DOMAIN="$2"; STACK="$3"; REGION="$4"
CADDY_IMAGE="caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0"
ETC=/etc/crisisline
NET=crisisline
APP=crisisline-app

mountpoint -q /srv/crisisline/data || { echo "data disk is not mounted"; exit 1; }
install -d -m 700 "$ETC"

echo "logging in to ECR and pulling the image"
aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "${IMAGE%%/*}" >/dev/null
docker pull --quiet "$IMAGE" >/dev/null

echo "writing settings"
umask 077
NEW_ENV="$ETC/app.env.new"
{
  echo "PUBLIC_BASE_URL=https://$DOMAIN"
  echo "TRUST_PROXY=true"
  echo "DATABASE_PATH=/data/crisisline.sqlite"
  aws ssm get-parameters-by-path --region "$REGION" --path "/$STACK/app/" --with-decryption --recursive \
    --query 'Parameters[].[Name,Value]' --output text | while IFS=$'\t' read -r name value; do
      printf '%s=%s\n' "${name##*/}" "$value"
    done
} > "$NEW_ENV"
# Keep the settings the running version started with, so a rollback can use them again.
HAD_ENV=false
if [ -f "$ETC/app.env" ]; then cp -p "$ETC/app.env" "$ETC/app.env.previous"; HAD_ENV=true; fi
mv "$NEW_ENV" "$ETC/app.env"
echo "settings: $(cut -d= -f1 "$ETC/app.env" | sort | tr '\n' ' ')"

docker network inspect "$NET" >/dev/null 2>&1 || docker network create "$NET" >/dev/null

PREVIOUS=""
[ -f "$ETC/current-image" ] && PREVIOUS="$(cat "$ETC/current-image")"

start_app() {
  docker rm -f "$APP" >/dev/null 2>&1 || true
  docker run -d --name "$APP" --restart unless-stopped --network "$NET" \
    --env-file "$ETC/app.env" -v /srv/crisisline/data:/data \
    --log-opt max-size=20m --log-opt max-file=5 "$1" >/dev/null
}

ready() {
  local body
  for _ in $(seq 1 30); do
    body="$(docker exec "$APP" wget -qO- http://127.0.0.1:8080/readyz 2>/dev/null || true)"
    if [[ "$body" == *'"ready"'* ]]; then return 0; fi
    sleep 2
  done
  return 1
}

echo "starting $IMAGE"
start_app "$IMAGE"
if ! ready; then
  echo "new image did not become ready; last log lines:"
  docker logs --tail 20 "$APP" 2>&1 | sed -E 's/(TOKEN|KEY|SECRET)[^ ]*/[redacted]/g' || true
  if [ -n "$PREVIOUS" ]; then
    # Back to the previous image AND its settings: new settings alone can stop the app from
    # starting (also when the image is unchanged), so they must not be reused for the rollback.
    if [ "$HAD_ENV" = true ]; then
      mv "$ETC/app.env" "$ETC/app.env.failed"
      cp -p "$ETC/app.env.previous" "$ETC/app.env"
      echo "restored the previous settings"
    fi
    echo "rolling back to $PREVIOUS"
    start_app "$PREVIOUS"
    if ready; then echo "rollback ready: the previous version is running again"; else echo "rollback also failed"; fi
  fi
  exit 1
fi
echo "$IMAGE" > "$ETC/current-image"

cat > "$ETC/Caddyfile" <<EOF
$DOMAIN {
	encode zstd gzip
	reverse_proxy $APP:8080
}
EOF
RUNNING="$(docker ps --format '{{.Names}}')"
if ! grep -qx crisisline-caddy <<<"$RUNNING"; then
  echo "starting Caddy"
  docker rm -f crisisline-caddy >/dev/null 2>&1 || true
  docker run -d --name crisisline-caddy --restart unless-stopped --network "$NET" \
    -p 80:80 -p 443:443 -v "$ETC/Caddyfile:/etc/caddy/Caddyfile:ro" \
    -v caddy_data:/data -v caddy_config:/config "$CADDY_IMAGE" >/dev/null
else
  docker exec crisisline-caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null
fi

docker image prune -af --filter "until=168h" >/dev/null 2>&1 || true
echo "deployed $IMAGE"
