#!/usr/bin/env bash
# Tests for the keystore password handling (keystore-lib.sh) and for `attacks.sh --check-keystore`.
# Uses a FAKE `cast` on PATH and a fake keystore, so it needs no real keystore, no network and no keys, and sends nothing.
# The fake is deliberately strict: it reads the password file TWICE, compares bytes exactly, records the file/dir permissions,
# and can emulate a tool that trims trailing whitespace from the file.
# Run: bash script/evidence/test-keystore.sh      (also part of `make check`)
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/tmp"
export TMPDIR="$T/tmp"
OWNER_ADDR=0xc72C940d8678053EE36e1844b1Df71A9c6041301
FAKE_LOG="$T/fake.log"; export FAKE_LOG
EXPECTED="$T/expected"; export EXPECTED
PROMPT="$T/prompt"; export PROMPT

# ---- the fake cast -----------------------------------------------------------------------------------------------------
cat > "$T/bin/cast" <<'FAKE'
#!/usr/bin/env bash
{ printf 'ARGS:'; printf ' [%s]' "$@"; echo; env | sed 's/^/ENV: /'; } >> "$FAKE_LOG"
if [[ "${1:-} ${2:-}" != "wallet address" ]]; then echo "ERROR: unexpected cast command: $*" >> "$FAKE_LOG"; echo "fake cast: unsupported" >&2; exit 2; fi
shift 2; acct=""; pf=""
while [[ $# -gt 0 ]]; do case "$1" in --account) acct="$2"; shift 2;; --password-file) pf="$2"; shift 2;; *) shift;; esac; done
[[ "$acct" == "${FAKE_ACCOUNT:-testacct}" ]] || { echo "Error: keystore not found for '$acct'" >&2; exit 1; }
if [[ -n "$pf" ]]; then
  [[ -f "$pf" && ! -p "$pf" ]] || { echo "Error: password file is not a regular file" >&2; echo "NOTREGULAR" >> "$FAKE_LOG"; exit 1; }
  mode="$(stat -f '%Lp' "$pf" 2>/dev/null || stat -c '%a' "$pf")"
  dmode="$(stat -f '%Lp' "$(dirname "$pf")" 2>/dev/null || stat -c '%a' "$(dirname "$pf")")"
  echo "PWFILE: mode=$mode dirmode=$dmode" >> "$FAKE_LOG"
  first="$(cat "$pf")"; second="$(cat "$pf")"            # a tool that opens its password file more than once
  [[ -n "$first" && "$first" == "$second" ]] || { echo "Error: empty password" >&2; exit 1; }
  if [[ "${FAKE_TRIM:-0}" == "1" ]]; then                  # emulate a tool that trims trailing whitespace
    first="${first%"${first##*[![:space:]]}"}"
    [[ "$first" == "$(cat "$EXPECTED")" ]] || { echo "Error: Mac Mismatch (wrong password)" >&2; exit 1; }
  else
    cmp -s "$pf" "$EXPECTED" || { echo "Error: Mac Mismatch (wrong password)" >&2; exit 1; }   # byte for byte
  fi
else
  IFS= read -r typed < "$PROMPT"                           # stands for the terminal prompt
  [[ "$typed" == "$(cat "$EXPECTED")" ]] || { echo "Error: Mac Mismatch (wrong password)" >&2; exit 1; }
fi
echo "${FAKE_ADDRESS:-0xc72C940d8678053EE36e1844b1Df71A9c6041301}"
FAKE
chmod +x "$T/bin/cast"
export PATH="$T/bin:$PATH"

# ---- tiny test framework ------------------------------------------------------------------------------------------------
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf '  ok   %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  FAIL %s\n' "$1"; }
check(){ if [[ "$2" == "$3" ]]; then ok "$1"; else bad "$1 (expected '$3', got '$2')"; fi; }
has()  { if grep -qF -- "$2" "$3"; then ok "$1"; else bad "$1"; fi; }
lacks(){ if grep -qF -- "$2" "$3"; then bad "$1"; else ok "$1"; fi; }

# run_case PASSWORD_TYPED PASSWORD_REAL TRIM PROMPT_TYPED  ->  prints "ADDR|MODE" (or "DIED") ; stderr kept in $T/err
run_case() {
  printf '%s' "$2" > "$EXPECTED"; printf '%s\n' "$4" > "$PROMPT"; : > "$FAKE_LOG"
  (
    export FAKE_TRIM="$3"
    # shellcheck disable=SC1091
    source "$HERE/keystore-lib.sh"
    ACCOUNT=testacct; OWNER="$OWNER_ADDR"
    die() { echo "DIE: $*" >&2; exit 1; }
    lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
    read_owner_password < <(printf '%s\n' "$1") 2>/dev/null
    unlock_keystore 2>>"$T/err"
    echo "$KS_ADDR|$PW_MODE"
  ) 2>>"$T/err" || echo "DIED"
}

echo "== passwords are read and passed exactly (file method, strict fake) =="
i=0
while IFS= read -r -d '' pw; do
  i=$((i+1)); : > "$T/err"
  got="$(run_case "$pw" "$pw" 0 "$pw")"
  check "password #$i unlocks with the file method" "$got" "$OWNER_ADDR|file"
done < <(
  printf '%s\0' \
    'correct horse battery staple' \
    ' leading and trailing ' \
    'ends-with-space ' \
    'back\slash \n and \\ double' \
    $'tab\tinside' \
    'ünï©ode-密码-🔑' \
    "\$dollar \`tick\` 'sq' \"dq\" *glob?[x] ~tilde !bang" \
    '-leading-dash' \
    '--password=looks-like-a-flag' \
    'semi;colon&amp|pipe>redir<in' \
    'a'
)

echo "== a wrong password is refused, with cast's real message =="
: > "$T/err"; got="$(run_case 'wrong-password' 'the-real-one' 0 'wrong-password')"
check "wrong password dies" "$got" "DIED"
has "cast's real error is shown (not a guess)" "Mac Mismatch" "$T/err"

echo "== hygiene: the password is never in an argument, the environment, or left on disk =="
PW='Zq7!uniqueSecretToken ok'
: > "$T/err"; run_case "$PW" "$PW" 0 "$PW" >/dev/null
lacks "password not in any cast argument" "$PW" "$FAKE_LOG"
lacks "password not in the environment cast sees" "$PW" "$FAKE_LOG"
lacks "OWNER_PW is not exported" "OWNER_PW=" "$FAKE_LOG"
lacks "the unsafe --password flag is never used" "[--password]" "$FAKE_LOG"
has "cast was given a regular file, not a pipe" "PWFILE:" "$FAKE_LOG"
lacks "never a non-regular file" "NOTREGULAR" "$FAKE_LOG"
has "file mode 600 inside a mode-700 directory" "PWFILE: mode=600 dirmode=700" "$FAKE_LOG"
check "no password file is left behind" "$(ls "$T/tmp" | grep -c 'reversa-pw' )" "0"

echo "== fallback: a tool that trims the file's trailing space, the prompt still works =="
PW2='trailing-space-password '
: > "$T/err"; got="$(run_case "$PW2" "$PW2" 1 "$PW2")"
check "falls back to cast's own prompt" "$got" "$OWNER_ADDR|prompt"
has "the file method's failure is reported" "did not unlock" "$T/err"
has "the failure explains the likely cause without showing the password" "trailing-space" "$T/err"
lacks "the password is not printed" "$PW2" "$T/err"
check "no password file is left behind after the fallback" "$(ls "$T/tmp" | grep -c 'reversa-pw')" "0"
got="$(run_case 'plain-no-trailing' 'plain-no-trailing' 1 'plain-no-trailing')"
check "a normal password still uses the file method with a trimming tool" "$got" "$OWNER_ADDR|file"

echo "== describe_password shows kinds of characters, never the password =="
( source "$HERE/keystore-lib.sh"; OWNER_PW=' a\b'; out="$(describe_password)"
  case "$out" in *leading-space*backslash*|*backslash*leading-space*) exit 0;; *) echo "got: $out"; exit 1;; esac ) && ok "reports leading-space and backslash" || bad "describe_password"
( source "$HERE/keystore-lib.sh"; OWNER_PW='SecretValue123'; out="$(describe_password)"; [[ "$out" != *SecretValue123* ]] ) && ok "does not echo the password" || bad "describe_password leaked"

echo "== wiping is safe and complete =="
( source "$HERE/keystore-lib.sh"; OWNER_PW='x y'; make_pw_file; p="$PW_FILE"; [[ -f "$p" ]] || exit 1; wipe_pw_file; wipe_pw_file; [[ ! -e "$p" ]] ) && ok "file and directory removed, wipe is repeatable" || bad "wipe"

echo "== attacks.sh --check-keystore: unlocks, prints the address, sends nothing =="
printf '%s' 'pw for the script' > "$EXPECTED"; : > "$FAKE_LOG"
out="$(KEYSTORE_ACCOUNT=testacct FAKE_ACCOUNT=testacct bash "$HERE/attacks.sh" --check-keystore < <(printf '%s\n' 'pw for the script') 2>&1)"; rc=$?
check "exits 0" "$rc" "0"
case "$out" in *"unlocked (method: file)"*"$OWNER_ADDR"*) ok "prints the owner's address and the method" ;; *) bad "output: $out" ;; esac
case "$out" in *"Nothing was sent."*) ok "says nothing was sent" ;; *) bad "no 'Nothing was sent'" ;; esac
lacks "never called cast send or any other command" "ERROR: unexpected cast command" "$FAKE_LOG"
lacks "the password is not in the output" "pw for the script" <(printf '%s' "$out")
out="$(KEYSTORE_ACCOUNT=other-account FAKE_ACCOUNT=testacct bash "$HERE/attacks.sh" --check-keystore < <(printf '%s\n' 'x') 2>&1)"; rc=$?
check "a missing keystore fails" "$([[ $rc -ne 0 ]] && echo failed)" "failed"
case "$out" in *"keystore not found"*) ok "and shows cast's real message" ;; *) bad "no real message: $out" ;; esac
out="$(FAKE_ADDRESS=0x70997970C51812dc3A010C7d01b50e0d17dc79C8 KEYSTORE_ACCOUNT=testacct bash "$HERE/attacks.sh" --check-keystore < <(printf '%s\n' 'pw for the script') 2>&1)"; rc=$?
check "a keystore that is not the owner fails" "$([[ $rc -ne 0 ]] && echo failed)" "failed"

echo
echo "$PASS passed, $FAIL failed"
[[ "$FAIL" -eq 0 ]]
