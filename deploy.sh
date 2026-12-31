#!/usr/bin/env bash
# ==============================================================================
# 🚀 WhatsApp AI Sales Agent & OpenWA Gateway — Server Deployment Script
# ==============================================================================
# Prevents server OOM crashes, cleans stale Docker cache, allocates swap space,
# and executes a sequential, low-memory production build & restart.
# ==============================================================================

set -e

GREEN='\033[0;32m'
CYAN='\033[0;36m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

echo -e "${CYAN}======================================================================${NC}"
echo -e "${CYAN} 🚀 WhatsApp AI Sales Agent — Safe Server Deployment${NC}"
echo -e "${CYAN}======================================================================${NC}"

# ------------------------------------------------------------------------------
# Step 1: Ensure 4 GB Swap Space to prevent OOM Crashes
# ------------------------------------------------------------------------------
SWAP_TOTAL=$(free -m | awk '/^Swap:/ {print $2}')
if [ "$SWAP_TOTAL" -lt 2000 ]; then
  echo -e "${YELLOW}⚠️  Low/Missing Swap space detected (${SWAP_TOTAL}MB). Allocating 4GB swap space to prevent build crashes...${NC}"
  sudo swapoff -a || true
  sudo rm -f /swapfile || true
  sudo fallocate -l 4G /swapfile || sudo dd if=/dev/zero of=/swapfile bs=1M count=4096
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  echo -e "${GREEN}✓ 4GB Swap space enabled!${NC}"
else
  echo -e "${GREEN}✓ Swap space active (${SWAP_TOTAL}MB)${NC}"
fi

# ------------------------------------------------------------------------------
# Step 2: Clean Stale Images & System Logs (Preserves Build Cache)
# ------------------------------------------------------------------------------
echo -e "${CYAN}▸ Cleaning unused dangling images and system logs...${NC}"
docker image prune -f || true
sudo apt-get clean || true
sudo journalctl --vacuum-time=1d || true
echo -e "${GREEN}✓ Cleaned system logs & dangling images (Build cache preserved)!${NC}"

# ------------------------------------------------------------------------------
# Step 3: Git Pull Latest Code
# ------------------------------------------------------------------------------
echo -e "${CYAN}▸ Pulling latest code from GitHub (main)...${NC}"
git pull origin main

# ------------------------------------------------------------------------------
# Step 4: Ensure .env exists with cryptographically random secrets
# ------------------------------------------------------------------------------
set_env_var() {
  local key="$1"
  local value="$2"
  if grep -q "^${key}=" .env 2>/dev/null; then
    sed -i "s|^${key}=.*|${key}=\"${value}\"|" .env
  else
    echo "${key}=\"${value}\"" >> .env
  fi
}

get_env_var() {
  local key="$1"
  grep -E "^${key}=" .env 2>/dev/null | tail -n 1 | cut -d '=' -f 2- | tr -d '"'\''\r\n ' || true
}

if [ ! -f .env ]; then
  if ! command -v openssl &> /dev/null; then
    echo -e "${RED}✖ openssl is required to generate random deployment secrets. Install openssl or create .env manually.${NC}"
    exit 1
  fi
  echo -e "${YELLOW}⚠️  .env file not found. Initializing .env with cryptographically random secrets...${NC}"
  cp .env.example .env
  chmod 600 .env

  GENERATED_PG_PASS=$(openssl rand -hex 32)
  GENERATED_REDIS_PASS=$(openssl rand -hex 32)
  GENERATED_API_KEY=$(openssl rand -hex 32)

  set_env_var "POSTGRES_PASSWORD" "$GENERATED_PG_PASS"
  set_env_var "DATABASE_PASSWORD" "$GENERATED_PG_PASS"
  set_env_var "DATABASE_URL" "postgresql://postgres:${GENERATED_PG_PASS}@postgres:5432/whatsapp_platform?schema=public"
  set_env_var "REDIS_PASSWORD" "$GENERATED_REDIS_PASS"
  set_env_var "OPENWA_API_KEY" "$GENERATED_API_KEY"
  set_env_var "API_MASTER_KEY" "$GENERATED_API_KEY"
  echo -e "${GREEN}✓ Generated .env with random PostgreSQL, Redis, and OpenWA API secrets (permissions 600).${NC}"
fi

MISSING_SECRETS=()
for REQUIRED_VAR in POSTGRES_PASSWORD REDIS_PASSWORD OPENWA_API_KEY API_MASTER_KEY; do
  VAL="${!REQUIRED_VAR:-$(get_env_var "$REQUIRED_VAR")}"
  if [ -z "$VAL" ]; then
    MISSING_SECRETS+=("$REQUIRED_VAR")
  fi
done

if [ "${#MISSING_SECRETS[@]}" -gt 0 ]; then
  echo -e "${RED}✖ Missing required secret(s) in .env: ${MISSING_SECRETS[*]}${NC}"
  echo -e "${RED}  Populate these variables (e.g. with 'openssl rand -hex 32') before deploying.${NC}"
  exit 1
fi

# ------------------------------------------------------------------------------
# Step 5: Sequential Low-Memory Build
# ------------------------------------------------------------------------------
echo -e "${CYAN}▸ Executing sequential container builds (prevents memory spikes)...${NC}"

# Set Node build memory limit to 1.5 GB per build process & enable live progress logging
export NODE_OPTIONS="--max-old-space-size=1536"
export DOCKER_BUILDKIT=1
export BUILDKIT_PROGRESS=plain

echo -e "${CYAN}  1/4 Building PostgreSQL & Redis services...${NC}"
docker compose build postgres redis

echo -e "${CYAN}  2/4 Building OpenWA Gateway container...${NC}"
docker compose build gateway

echo -e "${CYAN}  3/4 Building Next.js Application container...${NC}"
docker compose build app

# ------------------------------------------------------------------------------
# Step 6: Start All Services
# ------------------------------------------------------------------------------
echo -e "${CYAN}▸ Starting production microservices...${NC}"
docker compose up -d

echo -e "${GREEN}======================================================================${NC}"
echo -e "${GREEN} 🎉 Deployment Complete & Microservices Online!${NC}"
echo -e "${GREEN}======================================================================${NC}"
docker compose ps
