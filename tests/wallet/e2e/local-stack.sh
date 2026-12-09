#!/usr/bin/env bash
# LOCAL ONLY: anvil (chain 31337) -> deploy -> allowlist-only canary mode -> indexer + relayer, then the extension's
# private-flow e2e (shield / send privately / unshield through the popup). Same steps as scripts/e2e-local.sh.
# Works in Git Bash on Windows. Uses anvil's public test keys; nothing touches a public network.
#   bash apps/extension/test/e2e/local-stack.sh
set -euo pipefail
EXT="$(cd "$(dirname "$0")/../.." && pwd)"
ROOT="$(cd "$EXT/../.." && pwd)"
BIN="$ROOT/packages/contracts/node_modules/.bin"
RPC=http://127.0.0.1:8545
ADMIN_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80   # anvil account 0 (public)
RELAYER_KEY=0x59c6995e998f97a5a0044966f0945389dc9c86dae88c7a8412f4603b6b78690d # anvil account 1 (public)
LOGS="$EXT/.e2e-logs"; mkdir -p "$LOGS"
PIDS=()
cleanup() {
  for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null || true; done
  # Windows: the npm shims spawn native children that can outlive the bash wrappers. Stop exactly the processes
  # listening on our ports (they were free when we started, see the check below).
  if command -v netstat >/dev/null 2>&1 && command -v taskkill >/dev/null 2>&1; then
    for port in 8545 8081 8082; do
      for pid in $(netstat -ano | awk -v p=":$port" '$2 ~ p"$" && $4 == "LISTENING" {print $5}' | sort -u); do
        taskkill //F //T //PID "$pid" >/dev/null 2>&1 || true
      done
    done
  fi
}
trap cleanup EXIT

for url in $RPC http://localhost:8081/health http://localhost:8082/v1/info; do
  if curl -s -m 2 -o /dev/null "$url"; then echo "something already listens on $url: stop it first"; trap - EXIT; exit 1; fi
done
"$BIN/anvil" --silent --block-time 1 > "$LOGS/anvil.log" 2>&1 & PIDS+=($!)
for i in $(seq 30); do "$BIN/cast" block-number -r $RPC >/dev/null 2>&1 && break; sleep 1; done

cd "$ROOT/packages/contracts"
[ -d lib/forge-std ] || node scripts/setup.mjs
"$BIN/forge" script script/Deploy.s.sol --rpc-url $RPC --private-key $ADMIN_KEY --broadcast --slow > "$LOGS/deploy.log" 2>&1
DEP="$ROOT/packages/contracts/deployments/31337.json"
GUARD=$(node -e "console.log(require(process.argv[1]).guard)" "$DEP")
ADMIN=$(node -e "console.log(require(process.argv[1]).admin)" "$DEP")
"$BIN/cast" send "$GUARD" "setAllowlisted(address[],bool)" "[$ADMIN]" true --private-key $ADMIN_KEY -r $RPC >/dev/null
"$BIN/cast" send "$GUARD" "setAllowlistOnly(bool)" true --private-key $ADMIN_KEY -r $RPC >/dev/null
echo "deployed: $DEP"

rm -f "$LOGS"/indexer.sqlite*
(cd "$ROOT/services/indexer" && RPC_URL=$RPC DEPLOYMENT=$DEP DB_PATH="$LOGS/indexer.sqlite" PORT=8081 \
  exec node --no-warnings=ExperimentalWarning --import tsx src/index.ts > "$LOGS/indexer.log" 2>&1) & PIDS+=($!)
(cd "$ROOT/services/relayer" && RPC_URL=$RPC DEPLOYMENT=$DEP PORT=8082 RELAYER_PRIVATE_KEY=$RELAYER_KEY \
  exec node --import tsx src/index.ts > "$LOGS/relayer.log" 2>&1) & PIDS+=($!)
for i in $(seq 60); do curl -sf localhost:8081/health >/dev/null && curl -sf localhost:8082/v1/info >/dev/null && break; sleep 1; done
RELAYER=$(curl -s localhost:8082/v1/info | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).relayer))")
"$BIN/cast" rpc anvil_setBalance "$RELAYER" 0x8AC7230489E80000 -r $RPC >/dev/null
# the wallet only relays through the relayer the deployment pins (SDK relayGuard: RELAYER_NOT_TRUSTED otherwise)
node -e "const f=process.argv[1],d=require(f);d.relayer=process.argv[2];require('fs').writeFileSync(f,JSON.stringify(d,null,2))" "$DEP" "$RELAYER"
echo "indexer + relayer up"

cd "$EXT"
node --import tsx build.ts --dev
LOCAL_STACK=1 node --import tsx --test --test-timeout=900000 test/e2e/private.e2e.ts
echo "LOCAL PRIVATE E2E PASS"
# Sotto Connect: the official-site API against the same vault (balances, swap with approval, session tickets)
LOCAL_STACK=1 node --import tsx --test --test-timeout=1500000 test/e2e/connect.e2e.ts
echo "LOCAL SOTTO CONNECT E2E PASS"
