#!/usr/bin/env bash
set -euo pipefail

SERVER="188.245.49.145"
USER="vibez"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/deploy_vibez_ed25519}"
if [[ ! -f "$SSH_KEY" ]]; then
  echo "SSH key not found locally, fetching from 1Password..."
  op document get "SSH deploy_vibez_ed25519 (private)" --vault infra --out-file "$SSH_KEY"
  chmod 600 "$SSH_KEY"
fi
SSH="ssh -i $SSH_KEY"

# 0. Generate prod.env from 1Password
echo "Injecting secrets from 1Password..."
op inject -i env/prod.env.tpl -o env/prod.env -f

SLACK_NOTIFICATIONS_OP_ACCOUNT="${SLACK_NOTIFICATIONS_OP_ACCOUNT:-enamco.1password.com}"
SLACK_NOTIFICATIONS_OP_REF="op://Eng Admin/gz3fstsnolbqgvmqgfe6w72lau/naivtgjlnve3fxooq5dzstknvm"
SLACK_NOTIFICATIONS_WEBHOOK_URL="$(OP_ACCOUNT="$SLACK_NOTIFICATIONS_OP_ACCOUNT" op read "$SLACK_NOTIFICATIONS_OP_REF")"
printf '\nSLACK_NOTIFICATIONS_WEBHOOK_URL=%s\n' "$SLACK_NOTIFICATIONS_WEBHOOK_URL" >> env/prod.env

# 1. Sync source
rsync -azP --delete -e "$SSH" \
  --exclude 'node_modules' --exclude '.git' \
  --exclude 'dist' --exclude '.env' --exclude '.cache' \
  --exclude '.build' --exclude '.worktrees' \
  --exclude 'bun.lock' --exclude 'env/prod.env' \
  --exclude 'macos/VibezMac/VibezMac.xcodeproj' \
  --exclude '.claude/worktrees' \
  . "$USER@$SERVER:~/source/"

# 2. Sync compose + env
$SSH "$USER@$SERVER" "mkdir -p ~/deploy/.cache"
scp -i "$SSH_KEY" docker-compose.prod.yml "$USER@$SERVER:~/deploy/docker-compose.yml"
scp -i "$SSH_KEY" env/prod.env "$USER@$SERVER:~/deploy/prod.env"

# 3. Build on server
$SSH "$USER@$SERVER" bash -s <<'REMOTE'
  cd ~/source
  podman build --pull --no-cache -t vibez:local -f Dockerfile .

  cd ~/deploy
  podman compose down --remove-orphans 2>/dev/null || true
  podman compose up -d

  # Cleanup old images
  podman image prune -af --filter "until=24h" 2>/dev/null || true

  echo "=== Deploy complete ==="
  podman compose ps
REMOTE
