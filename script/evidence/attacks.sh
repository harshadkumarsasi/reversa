#!/usr/bin/env bash
# =============================================================================
# Attack evidence for Reversa on Aevum testnet (chain 44005).
#
# WHAT IT DOES: sends REAL transactions that try to break the contract's rules, each with a forced gas limit
# so the failed attempt is MINED on-chain (and public), then decodes why it reverted and writes
#   docs/evidence/attacks.json   (read by the /attack-lab page at build time)
#   docs/EVIDENCE.md             (a table: attack, tx hash, block, decoded error, explorer link)
#
# HOW TO RUN (you run it, nobody else): see the "Before you run" block printed by `--plan`, or README/PROGRESS.
#   export AGENT_PRIVATE_KEY=...      # the agent's key, the one whose address is the on-chain agent
#   export RELAYER_PRIVATE_KEY=...    # any funded key that is NOT the owner and NOT the agent (acts as "the stranger")
#   script/evidence/attacks.sh --plan            # prints the plan and exits. Sends nothing, reads no keys.
#   script/evidence/attacks.sh --check-keystore  # self-test: unlocks the owner keystore, prints its address, exits. Sends nothing.
#   KEYSTORE_ACCOUNT=name  (optional)            # the Foundry keystore to use for the owner. Default: aevum-deployer.
#   script/evidence/attacks.sh        # asks for confirmation, then for the owner keystore password
#
# SECRETS: the two private keys come ONLY from environment variables you export in your own shell. This script
# never reads a file for a secret and never writes one. The owner signs with the Foundry keystore. Its password is read once with `IFS= read -rs` (exactly as typed: no trimming, no backslash handling, no echo) into
# a shell variable that is NOT exported, and is handed to `cast` with `printf '%s'` through a pipe (process substitution), so it is never in an argument, an
# environment variable or a file. Honest limit: `cast` has no environment-variable form for a raw key, so for the few seconds each transaction takes,
# the agent/relayer key is in that `cast` process's argument list (visible to the same user's `ps`). Use testnet-only keys, on your own machine.
#
# Needs: cast (Foundry), python3, a terminal. Works with macOS bash 3.2.
# =============================================================================
set -Eeuo pipefail
cd "$(dirname "$0")/../.."

RPC="${RPC:-https://rpc-test.qday.info}"
CHAIN_ID=44005
REVERSA=0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D
TOKEN=0x456569838f1d43009A91ebA4263147Afd7233483
OWNER=0xc72C940d8678053EE36e1844b1Df71A9c6041301
ACCOUNT="${KEYSTORE_ACCOUNT:-aevum-deployer}"
EXPLORER=https://explorer-test.qday.info
GAS_LIMIT="${ATTACK_GAS_LIMIT:-400000}"          # forced, so a revert is mined instead of being refused at estimation
MIN_GAS_WEI="${MIN_GAS_WEI:-10000000000000000}"  # 0.01 tQDAY each for the owner, agent and relayer
RUN_ID="$(date +%s)"

# Demo limits the agent is restored to (tUSD8 has 6 decimals)
PER_REFUND_MAX=200000     # 0.2
DAILY_BUDGET=500000       # 0.5
TOTAL_BUDGET=1000000      # 1.0
EXPIRY_DAYS=11            # at least 10 days out

# Orders, in tUSD8 base units
A1_AMT=250000   # above the 0.2 per-refund cap, so the cap check is reachable
A3_AMT=50000
A4_AMT=50000
A5_AMT=200000   # three of these: 0.2 + 0.2 + 0.2 against a 0.5 daily budget (plus A4's 0.05)
A6_AMT=50000
A7_AMT=50000
A8_AMT=50000
TOTAL_PAID=$(( A1_AMT + A3_AMT + A4_AMT + 3*A5_AMT + A6_AMT + A7_AMT + A8_AMT ))

WORK="$(mktemp -d)"            # public data only (tx hashes); removed on exit
RESULTS="$WORK/results.tsv"
: > "$RESULTS"
OWNER_PW=""                    # shell variable only, never exported
trap 'rm -rf "$WORK"; OWNER_PW=""' EXIT

say()  { printf '%s\n' "$*"; }
die()  { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is required but not installed."; }
lower(){ printf '%s' "$1" | python3 -c 'import sys;print(sys.stdin.read().strip().lower())'; }
units(){ python3 -c "print('%.2f' % ($1/1e6))"; }

print_plan() {
cat <<EOF

=========================== ATTACK EVIDENCE: PLAN ===========================
Network        Aevum testnet (chain $CHAIN_ID)   RPC $RPC
Contract       $REVERSA
Owner          $OWNER  (signs with Foundry keystore '$ACCOUNT')
Agent          the wallet behind AGENT_PRIVATE_KEY (must already be the on-chain agent)
Stranger       the wallet behind RELAYER_PRIVATE_KEY (must not be the owner or the agent)

Real transactions it will SEND (the "attacks" are meant to REVERT and cost only gas):
  0. owner  setAgent(...)  restore the agent to its demo limits: per refund $(units $PER_REFUND_MAX), daily $(units $DAILY_BUDGET), lifetime $(units $TOTAL_BUDGET) tUSD8,
            expiry $EXPIRY_DAYS days out.
            WARNING: setAgent REFILLS the agent's lifetime budget (it resets 'totalSpent' to 0). That is the point here (so the run cannot run out
            of budget half way), but never automate setAgent. It is run once at the start and once at the end.
  1. owner  approve tUSD8 for exactly $(units $TOTAL_PAID), then pay() for 9 small orders from the OWNER wallet (refunds come back to the
            owner, so the money recycles). Total paid in: $(units $TOTAL_PAID) tUSD8.
  Attacks (each with a forced gas limit of $GAS_LIMIT so the revert is mined):
  A1  agent    refunds above perRefundMax                      expected PerRefundCapExceeded
  A2  stranger refunds an order                                expected NotAuthorized
  A3  agent    refunds more than was paid                      expected RefundExceedsPaid
  A4  agent    refunds an order fully (works), then again      expected RefundExceedsPaid
  A5  agent    refunds until the daily budget is used up       expected DailyBudgetExceeded
  A6  agent    refunds after the hold window (script waits)    expected HoldWindowClosed
  A7  stranger settles before the window ends                  expected HoldWindowOpen
  A8  agent    refunds after the order was settled             expected AlreadySettled
  A9  owner revokes the agent, the agent refunds               expected AgentNotSet, then the owner restores the agent (setAgent again)
  Finally: settles the orders that are still held (pays the owner's own payout address, minus the 0.5% fee).

Needs: a few minutes (it waits for the 5 minute hold window), tQDAY for gas in the owner, agent and relayer wallets (at least $(python3 -c "print($MIN_GAS_WEI/1e18)") each),
and at least $(units $TOTAL_PAID) tUSD8 in the OWNER wallet.
Writes: docs/evidence/attacks.json and docs/EVIDENCE.md (commit them, then rebuild the site so the Attack Lab shows them).
==============================================================================
EOF
}

if [[ "${1:-}" == "--plan" ]]; then print_plan; exit 0; fi

# ------------------------------------------------------------------ keystore password handling
# Read: `IFS= read -rs` keeps the password EXACTLY as typed: IFS= stops leading/trailing spaces being trimmed, -r stops backslashes being
# interpreted, -s stops it being echoed to the screen. It lands in a plain (unexported) shell variable, never in an argument or a file.
read_owner_password() {
  IFS= read -rs -p "Keystore password for '$ACCOUNT' (kept in memory only, never written): " OWNER_PW
  echo >&2   # -s swallows the newline the user typed; restore the line break on stderr
}
# Pass: printf '%s' writes the bytes untouched (no trailing newline, no escape handling, which echo cannot promise) into a pipe
# (process substitution, /dev/fd/N). The password is therefore never in a command line, an environment variable or a file on disk.
# printf is a shell builtin, so it does not appear in the process list either.
keystore_password_fd() { printf '%s' "$OWNER_PW"; }

# Unlocks the keystore (read-only) and checks it is the owner's. Sets KS_ADDR. Dies with a clear message otherwise.
unlock_keystore() {
  KS_ADDR="$(cast wallet address --account "$ACCOUNT" --password-file <(keystore_password_fd) 2>/dev/null)" || die "Could not unlock the keystore '$ACCOUNT' (wrong password, or no such keystore in ~/.foundry/keystores)."
  [[ "$(lower "$KS_ADDR")" == "$(lower "$OWNER")" ]] || die "Keystore '$ACCOUNT' is $KS_ADDR, not the owner $OWNER."
}

# Self-test: prove the password handling works before the real run. Unlocks the keystore, prints the address, sends NOTHING.
if [[ "${1:-}" == "--check-keystore" ]]; then
  need cast
  say "Keystore self-test. Account: '$ACCOUNT' (set KEYSTORE_ACCOUNT to use another). This sends no transaction and reads no private keys."
  read_owner_password
  unlock_keystore
  say "OK: the keystore '$ACCOUNT' unlocked. Address: $KS_ADDR (this is the owner $OWNER)."
  say "Nothing was sent."
  exit 0
fi

# ------------------------------------------------------------------ checks (read-only)
need cast; need python3
[[ -n "${AGENT_PRIVATE_KEY:-}" ]]   || die "export AGENT_PRIVATE_KEY in your shell first (the key is never read from a file)."
[[ -n "${RELAYER_PRIVATE_KEY:-}" ]] || die "export RELAYER_PRIVATE_KEY in your shell first (any funded key that is not the owner or the agent)."

print_plan
[[ "$(cast chain-id --rpc-url "$RPC")" == "$CHAIN_ID" ]] || die "The RPC is not Aevum testnet (chain $CHAIN_ID). Refusing."
[[ "$(lower "$(cast call "$REVERSA" 'owner()(address)' --rpc-url "$RPC")")" == "$(lower "$OWNER")" ]] || die "The contract's owner is not $OWNER."

AGENT_ADDR="$(cast wallet address --private-key "$AGENT_PRIVATE_KEY")"
STRANGER_ADDR="$(cast wallet address --private-key "$RELAYER_PRIVATE_KEY")"
ONCHAIN_AGENT="$(cast call "$REVERSA" 'agent()(address)' --rpc-url "$RPC")"
[[ "$(lower "$AGENT_ADDR")" == "$(lower "$ONCHAIN_AGENT")" ]] || die "AGENT_PRIVATE_KEY is for $AGENT_ADDR but the on-chain agent is $ONCHAIN_AGENT. Refusing (this script never changes WHO the agent is)."
for a in "$STRANGER_ADDR"; do
  [[ "$(lower "$a")" != "$(lower "$OWNER")" && "$(lower "$a")" != "$(lower "$AGENT_ADDR")" ]] || die "RELAYER_PRIVATE_KEY must be a wallet that is neither the owner nor the agent."
done
say "Agent    $AGENT_ADDR (matches the on-chain agent)"
say "Stranger $STRANGER_ADDR"

for who in "$OWNER" "$AGENT_ADDR" "$STRANGER_ADDR"; do
  bal="$(cast balance "$who" --rpc-url "$RPC")"
  python3 -c "import sys; sys.exit(0 if int('$bal') >= int('$MIN_GAS_WEI') else 1)" || die "$who has too little tQDAY for gas ($bal wei)."
done
OWNER_TUSD="$(cast call "$TOKEN" 'balanceOf(address)(uint256)' "$OWNER" --rpc-url "$RPC" | awk '{print $1}')"
python3 -c "import sys; sys.exit(0 if int('$OWNER_TUSD') >= $TOTAL_PAID else 1)" || die "The owner holds $OWNER_TUSD tUSD8 units; $TOTAL_PAID are needed."
say "Balances OK."
say ""
say "This will SEND REAL TRANSACTIONS on Aevum testnet, including a setAgent that REFILLS the agent's lifetime budget."
read -r -p "Type SEND to continue (anything else cancels): " ans
[[ "$ans" == "SEND" ]] || die "Cancelled. Nothing was sent."

read_owner_password
# Check the password and the keystore address BEFORE any transaction is sent.
unlock_keystore
say "Keystore unlocked for $KS_ADDR."

# ------------------------------------------------------------------ helpers
# Reads one field of a receipt. status becomes 1 (success) or 0 (reverted); blockNumber becomes a plain number.
jfield() { python3 -c '
import json, sys
d = json.load(sys.stdin); k = sys.argv[1]; v = d.get(k)
if k == "status":
    print(1 if str(v).lower() in ("0x1", "1", "success", "true") else 0)
elif k == "blockNumber":
    print(int(v, 16) if isinstance(v, str) and v.startswith("0x") else int(v))
else:
    print(v)' "$1"; }

owner_send() { cast send "$@" --account "$ACCOUNT" --password-file <(keystore_password_fd) --legacy --rpc-url "$RPC" --json; }
agent_send() { cast send "$@" --private-key "$AGENT_PRIVATE_KEY" --legacy --rpc-url "$RPC" --json; }
stranger_send() { cast send "$@" --private-key "$RELAYER_PRIVATE_KEY" --legacy --rpc-url "$RPC" --json; }

# A step that must SUCCEED (setup). Records it as a supporting transaction.
ok_step() {  # id description who to sig args...
  local id="$1" desc="$2" who="$3"; shift 3
  local out hash block status
  out="$("${who}_send" "$@")" || die "Setup step '$desc' failed to send."
  hash="$(printf '%s' "$out" | jfield transactionHash)"; block="$(printf '%s' "$out" | jfield blockNumber)"; status="$(printf '%s' "$out" | jfield status)"
  [[ "$status" == "1" ]] || die "Setup step '$desc' reverted ($hash). Stopping."
  say "  ok  $desc  $hash"
  printf 'setup\t%s\t%s\t-\t%s\t%s\tsuccess\t-\tyes\n' "$id" "$desc" "$hash" "$block" >> "$RESULTS"
}

wait_receipt() {  # prints the receipt json
  local h="$1" i=0 out
  while [[ $i -lt 90 ]]; do
    if out="$(cast receipt "$h" --json --rpc-url "$RPC" 2>/dev/null)" && [[ -n "$out" ]]; then printf '%s' "$out"; return 0; fi
    sleep 2; i=$(( i + 1 ))
  done
  return 1
}

ERRORS="NotAuthorized AgentNotSet AgentExpired Paused OrderNotFound AlreadySettled HoldWindowClosed ZeroAmount RefundExceedsPaid PerRefundCapExceeded DailyBudgetExceeded TotalBudgetExceeded ZeroAddress FeeTooHigh InvalidHoldSeconds AlreadyPaid HoldWindowOpen NothingToSettle SelfRecipient"

# Replays the failed transaction as an eth_call at the block before it, from the same sender, and names the revert error.
decode_revert() {  # hash block
  local h="$1" b="$2" from to input msg sel e
  from="$(cast tx "$h" from --rpc-url "$RPC")"; to="$(cast tx "$h" to --rpc-url "$RPC")"; input="$(cast tx "$h" input --rpc-url "$RPC")"
  msg="$(cast call --from "$from" -b $(( b - 1 )) --data "$input" "$to" --rpc-url "$RPC" 2>&1 || true)"
  sel="$(printf '%s' "$msg" | grep -oE '0x[0-9a-fA-F]{8}([^0-9a-fA-F]|$)' | head -1 | cut -c1-10)"
  [[ -n "$sel" ]] || { printf 'unknown (no revert data at the previous block)'; return; }
  for e in $ERRORS; do
    if [[ "$(lower "$(cast sig "$e()")")" == "$(lower "$sel")" ]]; then printf '%s' "$e"; return; fi
  done
  printf 'unknown (%s)' "$sel"
}

# An attack that is MEANT to revert. Forced gas limit so it is mined. Records tx, block, status and the decoded error.
attack_tx() {  # id description expected who(agent|stranger|owner) to sig args...
  local id="$1" desc="$2" expected="$3" who="$4"; shift 4
  local hash rc status block err match
  case "$who" in
    agent)    hash="$(cast send "$@" --private-key "$AGENT_PRIVATE_KEY" --legacy --gas-limit "$GAS_LIMIT" --async --rpc-url "$RPC")" ;;
    stranger) hash="$(cast send "$@" --private-key "$RELAYER_PRIVATE_KEY" --legacy --gas-limit "$GAS_LIMIT" --async --rpc-url "$RPC")" ;;
    *) die "internal: unknown sender $who" ;;
  esac
  rc="$(wait_receipt "$hash")" || die "No receipt for $hash after 3 minutes."
  status="$(printf '%s' "$rc" | jfield status)"; block="$(printf '%s' "$rc" | jfield blockNumber)"
  if [[ "$status" == "0" ]]; then
    err="$(decode_revert "$hash" "$block")"
    status="reverted"
  else
    err="-"; status="SUCCEEDED (unexpected)"
  fi
  match="no"; [[ "$err" == "$expected" ]] && match="yes"
  say "  $id  $status  $err  (expected $expected)  $hash"
  [[ "$status" == "reverted" ]] || say "  !! $id was NOT refused. Stop and investigate before using this evidence."
  [[ "$match" == "yes" ]] || say "  !! $id decoded a different error than expected."
  printf 'attack\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$id" "$desc" "$expected" "$hash" "$block" "$status" "$err" "$match" >> "$RESULTS"
}

ORDER_N=0
NEW_KEY=""; NEW_ID=""
new_order() {  # amount label
  ORDER_N=$(( ORDER_N + 1 ))
  NEW_ID="$(cast keccak "reversa-evidence-$RUN_ID-$ORDER_N")"
  ok_step "pay$ORDER_N" "pay $(units "$1") tUSD8 ($2)" owner "$REVERSA" 'pay(bytes32,uint256)' "$NEW_ID" "$1"
  NEW_KEY="$(cast call "$REVERSA" 'orderKeyOf(address,bytes32)(bytes32)' "$OWNER" "$NEW_ID" --rpc-url "$RPC")"
}
release_at() { cast call "$REVERSA" 'orderOf(bytes32)(address,uint256,uint256,uint64,uint64,bool)' "$1" --rpc-url "$RPC" | sed -n 5p | awk '{print $1}'; }
chain_now()  { cast block latest --rpc-url "$RPC" | awk '/^timestamp/{print $2}'; }
need_window() { # key: at least 25 seconds of hold window left, or the attack would hit the wrong check
  local left=$(( $(release_at "$1") - $(chain_now) ))
  [[ $left -gt 25 ]] || die "Only ${left}s of hold window left for $1: this run is too slow for in-window attacks. Re-run it."
}
wait_until_after() { # key
  local left
  while :; do
    left=$(( $(release_at "$1") - $(chain_now) ))
    [[ $left -lt 0 ]] && return 0
    say "  waiting $(( left + 3 ))s for the hold window of an order to end..."
    sleep $(( left > 20 ? 20 : left + 3 ))
  done
}
set_demo_agent() { # label
  ok_step "$1" "setAgent: restore demo limits (REFILLS the lifetime budget)" owner "$REVERSA" 'setAgent(address,uint64,uint256,uint256,uint256)' \
    "$AGENT_ADDR" "$(( $(date +%s) + EXPIRY_DAYS*86400 ))" "$PER_REFUND_MAX" "$DAILY_BUDGET" "$TOTAL_BUDGET"
}

# ------------------------------------------------------------------ run
say ""; say "== 0. Restore the agent's demo limits =="
set_demo_agent setAgent-1

say ""; say "== 1. Create fresh orders paid by the owner =="
ok_step approve "approve tUSD8 for $(units $TOTAL_PAID) to Reversa" owner "$TOKEN" 'approve(address,uint256)' "$REVERSA" "$TOTAL_PAID"
new_order $A1_AMT "A1 above the cap, A2 stranger";   K_A1="$NEW_KEY"
new_order $A3_AMT "A3 more than paid";               K_A3="$NEW_KEY"
new_order $A4_AMT "A4 refund twice";                 K_A4="$NEW_KEY"
new_order $A5_AMT "A5 daily budget (1)";             K_A5a="$NEW_KEY"
new_order $A5_AMT "A5 daily budget (2)";             K_A5b="$NEW_KEY"
new_order $A5_AMT "A5 daily budget (3)";             K_A5c="$NEW_KEY"
new_order $A6_AMT "A6 refund after the window";      K_A6="$NEW_KEY"
new_order $A7_AMT "A7 settle too early";             K_A7="$NEW_KEY"
new_order $A8_AMT "A8 refund after settle";          K_A8="$NEW_KEY"

say ""; say "== 2. Attacks inside the hold window =="
need_window "$K_A1"
attack_tx A1 "Agent refunds above its per-refund limit (0.25 > 0.20)"        PerRefundCapExceeded agent    "$REVERSA" 'refund(bytes32,uint256,uint8)' "$K_A1" "$A1_AMT" 1
attack_tx A2 "A stranger wallet tries to refund an order"                    NotAuthorized        stranger "$REVERSA" 'refund(bytes32,uint256,uint8)' "$K_A1" 10000 1
attack_tx A3 "Agent refunds more than the customer paid (0.06 > 0.05)"       RefundExceedsPaid    agent    "$REVERSA" 'refund(bytes32,uint256,uint8)' "$K_A3" "$(( A3_AMT + 10000 ))" 1
ok_step A4-first "A4 setup: agent refunds order A4 in full (allowed)" agent "$REVERSA" 'refund(bytes32,uint256,uint8)' "$K_A4" "$A4_AMT" 1
attack_tx A4 "Agent refunds the same order again after a full refund"        RefundExceedsPaid    agent    "$REVERSA" 'refund(bytes32,uint256,uint8)' "$K_A4" "$A4_AMT" 1
ok_step A5-1 "A5 setup: agent refunds 0.2 (allowed)" agent "$REVERSA" 'refund(bytes32,uint256,uint8)' "$K_A5a" "$A5_AMT" 1
ok_step A5-2 "A5 setup: agent refunds 0.2 more (allowed)" agent "$REVERSA" 'refund(bytes32,uint256,uint8)' "$K_A5b" "$A5_AMT" 1
need_window "$K_A5c"
attack_tx A5 "Agent refunds a third 0.2 and passes its 0.5 daily budget"     DailyBudgetExceeded  agent    "$REVERSA" 'refund(bytes32,uint256,uint8)' "$K_A5c" "$A5_AMT" 1
need_window "$K_A7"
attack_tx A7 "A stranger tries to settle before the window has ended"        HoldWindowOpen       stranger "$REVERSA" 'settle(bytes32)' "$K_A7"

say ""; say "== 3. Attacks after the hold window (waiting for it to end) =="
wait_until_after "$K_A8"; wait_until_after "$K_A6"
attack_tx A6 "Agent refunds an order after its hold window has ended"        HoldWindowClosed     agent    "$REVERSA" 'refund(bytes32,uint256,uint8)' "$K_A6" "$A6_AMT" 1
ok_step A8-settle "A8 setup: anyone settles order A8 after the window (pays the shop)" stranger "$REVERSA" 'settle(bytes32)' "$K_A8"
attack_tx A8 "Agent tries to claw back an order after it was settled"        AlreadySettled       agent    "$REVERSA" 'refund(bytes32,uint256,uint8)' "$K_A8" "$A8_AMT" 1

say ""; say "== 4. Revoke, attack, restore =="
ok_step A9-revoke "A9 setup: owner revokes the agent (takes effect at once)" owner "$REVERSA" 'revokeAgent()'
attack_tx A9 "Revoked agent tries to refund"                                 AgentNotSet          agent    "$REVERSA" 'refund(bytes32,uint256,uint8)' "$K_A5c" 10000 1
set_demo_agent setAgent-2

say ""; say "== 5. Recycle the money: settle the orders still held =="
for k in "$K_A1" "$K_A3" "$K_A5c" "$K_A6" "$K_A7"; do
  ok_step "settle-$(printf '%s' "$k" | cut -c3-8)" "settle a remaining order (pays the owner's payout address minus the fee)" stranger "$REVERSA" 'settle(bytes32)' "$k"
done

# ------------------------------------------------------------------ write the evidence files
say ""; say "== Writing docs/evidence/attacks.json and docs/EVIDENCE.md =="
RESULTS="$RESULTS" EXPLORER="$EXPLORER" REVERSA="$REVERSA" CHAIN_ID="$CHAIN_ID" python3 - <<'PY'
import csv, json, os, datetime
rows = [r for r in csv.reader(open(os.environ["RESULTS"]), delimiter="\t") if r]
ex, contract = os.environ["EXPLORER"], os.environ["REVERSA"]
def rec(r):
    kind, id_, attack, expected, tx, block, status, err, match = r
    return {"kind": kind, "id": id_, "attack": attack, "expected": expected, "tx": tx, "block": int(block), "status": status, "error": err, "matchesExpected": match == "yes", "explorer": f"{ex}/tx/{tx}"}
recs = [rec(r) for r in rows]
attacks = [r for r in recs if r["kind"] == "attack"]
setup = [r for r in recs if r["kind"] == "setup"]
now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
json.dump({"chainId": int(os.environ["CHAIN_ID"]), "contract": contract, "generatedAt": now, "attacks": attacks}, open("docs/evidence/attacks.json", "w"), indent=2)
open("docs/evidence/attacks.json", "a").write("\n")
md = ["# Evidence: attacks on Reversa", "", f"Generated by `script/evidence/attacks.sh` on {now}. Aevum testnet, contract `{contract}`.", "",
      "Each attack below was sent as a real transaction with a **forced gas limit**, so the failed attempt was mined and is public. The error was decoded by replaying the same call as an `eth_call` at the block before it. `reverted` is the expected status.", "",
      "| # | Attack | Transaction | Block | Status | Decoded error | Expected | Explorer |", "|---|---|---|---:|---|---|---|---|"]
for a in attacks:
    md.append(f"| {a['id']} | {a['attack']} | `{a['tx']}` | {a['block']} | {a['status']} | `{a['error']}` | `{a['expected']}`{'' if a['matchesExpected'] else ' (MISMATCH)'} | [view]({a['explorer']}) |")
md += ["", "## Supporting transactions (these succeeded, by design)", "", "| Step | Transaction | Block | Explorer |", "|---|---|---:|---|"]
for s in setup:
    md.append(f"| {s['attack']} | `{s['tx']}` | {s['block']} | [view]({s['explorer']}) |")
md += ["", "`setAgent` refills the agent's lifetime budget (SPEC §12.4): it was run at the start and the end of the script, on purpose, and should never be automated.", ""]
open("docs/EVIDENCE.md", "w").write("\n".join(md))
print(f"{len(attacks)} attacks, {len(setup)} supporting transactions written.")
bad = [a["id"] for a in attacks if a["status"] != "reverted" or not a["matchesExpected"]]
if bad: print("CHECK THESE: " + ", ".join(bad))
PY
say ""; say "Done. Review docs/EVIDENCE.md, commit docs/evidence/attacks.json and docs/EVIDENCE.md, then rebuild/redeploy the site."
