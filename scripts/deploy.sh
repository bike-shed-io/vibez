#!/usr/bin/env bash
set -euo pipefail

SERVER="188.245.49.145"
DEPLOY_USER="vibez" # not USER: ops reads $USER to find its keychain token
SSH_KEY="${SSH_KEY:-$HOME/.ssh/deploy_vibez_ed25519}"
if [[ ! -f "$SSH_KEY" ]]; then
  echo "SSH key not found locally, fetching from 1Password..."
  ops document get "SSH deploy_vibez_ed25519 (private)" --vault infra --out-file "$SSH_KEY"
  chmod 600 "$SSH_KEY"
fi
SSH="ssh -i $SSH_KEY"

HEALTH_URL="https://vibez.bike-shed.io/"

# 0. prod.env from the infra vault (service account, no Touch ID); the local copy is the fallback
echo "Fetching prod.env from 1Password..."
ENV_TMP="$(mktemp)"
if ops document get "vibez env/prod.env" --vault infra > "$ENV_TMP" 2>/dev/null && [[ -s "$ENV_TMP" ]]; then
  mv "$ENV_TMP" env/prod.env
else
  rm -f "$ENV_TMP"
  [[ -s env/prod.env ]] || { echo "No prod.env: 'ops' failed and there is no local copy. Not deploying." >&2; exit 1; }
  echo "ops failed, deploying with the local env/prod.env"
fi
# A stale local copy once shipped without Google keys and broke sign-in.
for key in GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET SESSION_SECRET; do
  grep -qE "^$key=.+" env/prod.env || { echo "env/prod.env has no $key. Not deploying." >&2; exit 1; }
done

# 1. Sync source
rsync -azP --delete -e "$SSH" \
  --exclude 'node_modules' --exclude '.git' \
  --exclude 'dist' --exclude '.env' --exclude '.cache' \
  --exclude '.build' --exclude '.worktrees' \
  --exclude 'bun.lock' --exclude 'env/prod.env' \
  --exclude 'macos/VibezMac/VibezMac.xcodeproj' \
  --exclude '.claude/worktrees' \
  . "$DEPLOY_USER@$SERVER:~/source/"

# 2. Sync compose + env
$SSH "$DEPLOY_USER@$SERVER" "mkdir -p ~/deploy/.cache"
scp -i "$SSH_KEY" docker-compose.prod.yml "$DEPLOY_USER@$SERVER:~/deploy/docker-compose.yml"
scp -i "$SSH_KEY" env/prod.env "$DEPLOY_USER@$SERVER:~/deploy/prod.env"

# 3. Build on server
$SSH "$DEPLOY_USER@$SERVER" bash -s <<'REMOTE'
  set -euo pipefail
  cd ~/source
  podman build --pull=always --no-cache -t vibez:local -f Dockerfile .

  cd ~/deploy
  podman compose down --remove-orphans 2>/dev/null || true
  podman compose up -d

  # Cleanup old images
  podman image prune -af --filter "until=24h" 2>/dev/null || true

  echo "=== Deploy complete ==="
  podman compose ps
REMOTE

# 4. Fail the deploy when the site does not answer
for _ in $(seq 1 12); do
  if curl -sf -o /dev/null -m 5 "$HEALTH_URL"; then echo "Healthy: $HEALTH_URL"; exit 0; fi
  sleep 5
done
echo "Site not answering after 60 s: $HEALTH_URL" >&2
exit 1
