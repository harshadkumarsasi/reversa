# shellcheck shell=bash
# =============================================================================
# Keystore password handling for script/evidence/attacks.sh. Sourced, never run on its own.
# Tested by script/evidence/test-keystore.sh (with a fake `cast`; no real keystore, no network).
#
# The caller must define: ACCOUNT (Foundry keystore name), OWNER (the expected address), and the functions die(), lower().
#
# THE PASSWORD:
#  - READ with `IFS= read -rs`: exactly as typed. IFS= keeps leading/trailing spaces, -r keeps backslashes, -s does not echo it.
#  - KEPT only in the shell variable OWNER_PW. Never exported, never in an argument, never printed or logged.
#  - HANDED TO cast in one of two ways, tried in this order:
#      "file"   a file made with printf '%s' (the exact bytes, no newline, no escapes) inside a private directory
#               (mktemp -d, mode 700) with umask 077 (file mode 600). It exists only while ONE cast command runs and is
#               overwritten and deleted right after (and by the exit trap if the script is interrupted).
#               Honest limit: for those milliseconds the password is on disk; overwriting a file does not guarantee the
#               bytes are gone from an SSD or a copy-on-write filesystem (APFS). If you do not accept that, use "prompt".
#      "prompt" cast asks for the password itself, on your terminal, for every transaction. Nothing is stored at all.
#               Used automatically if "file" does not unlock the keystore (for example if cast trims the file's contents).
#    A pipe or /dev/fd path is NOT used any more: a pipe can only be read once, and a tool that opens its password file twice,
#    or insists on a regular file, then sees an empty password.
# =============================================================================

OWNER_PW=""      # unexported
PW_DIR=""        # private temp directory while a password file exists
PW_FILE=""
PW_MODE=""       # "file" or "prompt", set by unlock_keystore
KS_ADDR=""
KS_LAST_ERROR="" # cast's own last error line from a failed unlock (never contains the password)

read_owner_password() {
  IFS= read -rs -p "Keystore password for '$ACCOUNT' (kept in memory only): " OWNER_PW
  echo >&2   # -s swallows the Enter key's newline; restore the line break
}

# Overwrite then delete the password file and its directory. Safe to call any time, any number of times.
wipe_pw_file() {
  if [[ -n "$PW_FILE" && -f "$PW_FILE" ]]; then
    local n
    n=$(( $(wc -c < "$PW_FILE") ))
    head -c "$n" /dev/zero > "$PW_FILE" 2>/dev/null || true
    rm -f "$PW_FILE"
  fi
  if [[ -n "$PW_DIR" ]]; then rmdir "$PW_DIR" 2>/dev/null || true; fi
  PW_FILE=""; PW_DIR=""
}

make_pw_file() {
  local old; old="$(umask)"
  umask 077
  PW_DIR="$(mktemp -d "${TMPDIR:-/tmp}/reversa-pw.XXXXXX")" || { umask "$old"; return 1; }
  PW_FILE="$PW_DIR/pw"
  printf '%s' "$OWNER_PW" > "$PW_FILE" || { umask "$old"; wipe_pw_file; return 1; }   # printf is a builtin: not in the process list
  umask "$old"
  chmod 600 "$PW_FILE" || { wipe_pw_file; return 1; }
}

# Runs `cast <args> --account NAME ...` for the owner, giving it the password the way PW_MODE says. Returns cast's exit status.
owner_cast() {
  local rc=0
  if [[ "$PW_MODE" == "prompt" ]]; then
    cast "$@" --account "$ACCOUNT" || rc=$?
  else
    make_pw_file || die "Could not create a private temporary file for the password."
    cast "$@" --account "$ACCOUNT" --password-file "$PW_FILE" || rc=$?
    wipe_pw_file
  fi
  return "$rc"
}

# Tries `cast wallet address` the same way the real transactions will be signed. Sets UNLOCK_ADDR on success (return 0).
# On failure sets KS_LAST_ERROR to cast's last error line (file mode only) and returns 1.
# NOT run in a subshell by its caller, so the globals survive.
UNLOCK_ADDR=""
try_unlock() {
  local out rc=0
  UNLOCK_ADDR=""; KS_LAST_ERROR=""
  if [[ "$PW_MODE" == "prompt" ]]; then
    # stderr is NOT captured here: cast's password prompt and any error go straight to your terminal.
    out="$(owner_cast wallet address)" || rc=$?
  else
    out="$(owner_cast wallet address 2>&1)" || rc=$?
  fi
  if [[ $rc -eq 0 ]]; then
    UNLOCK_ADDR="$(printf '%s\n' "$out" | grep -oE '0x[0-9a-fA-F]{40}' | tail -1)"
    [[ -n "$UNLOCK_ADDR" ]] && return 0
  fi
  [[ "$PW_MODE" == "prompt" ]] || KS_LAST_ERROR="$(printf '%s\n' "$out" | grep -v '^[[:space:]]*$' | tail -1)"
  return 1
}

# Describes the password WITHOUT showing it: only which kinds of characters it has. Helps explain a failure.
describe_password() {
  local notes=""
  [[ "$OWNER_PW" == " "* ]]            && notes="$notes leading-space"
  [[ "$OWNER_PW" == *" " ]]            && notes="$notes trailing-space"
  [[ "$OWNER_PW" == *"\\"* ]]          && notes="$notes backslash"
  [[ "$OWNER_PW" == *"'"* || "$OWNER_PW" == *'"'* ]] && notes="$notes quote"
  [[ "$OWNER_PW" == *'$'* || "$OWNER_PW" == *'`'* ]] && notes="$notes dollar-or-backtick"
  if [[ -n "$(printf '%s' "$OWNER_PW" | LC_ALL=C tr -d '[:print:]')" ]]; then notes="$notes non-ASCII-or-control"; fi
  printf '%s' "${notes:-nothing unusual}"
}

# Unlocks the keystore, checks it is the owner's, sets KS_ADDR and PW_MODE. Dies with cast's real error otherwise.
unlock_keystore() {
  PW_MODE="file"
  if ! try_unlock; then
    local file_err="$KS_LAST_ERROR"
    echo "  The password file method did not unlock '$ACCOUNT' (cast said: ${file_err:-nothing}). Trying cast's own password prompt instead." >&2
    echo "  (If this works, every owner transaction will ask for the password again. Password has: $(describe_password).)" >&2
    PW_MODE="prompt"
    try_unlock || die "Could not unlock the keystore '$ACCOUNT' either way (see cast's message above). Check the account name (ls ~/.foundry/keystores) and the password."
  fi
  KS_ADDR="$UNLOCK_ADDR"
  [[ "$(lower "$KS_ADDR")" == "$(lower "$OWNER")" ]] || die "Keystore '$ACCOUNT' is $KS_ADDR, not the owner $OWNER."
}
