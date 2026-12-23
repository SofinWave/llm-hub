#!/usr/bin/env bash
# Shared helpers for the <env>:env:* mise tasks. Source, do not execute.
# Values read from .env files and Infisical are never printed or passed as
# arguments; jq receives them through environment variables.

# The tree holding .infisical.json and every .env.example: the repo on a dev
# machine, an extracted release of the deploy kit (no .git) on the VPS.
ENV_ROOT="${ENV_ROOT:-$(git rev-parse --show-toplevel)}"
# Where pull writes apps/<app>/.env: the repo itself everywhere but the VPS,
# where releases come and go and the files stay in /app/store/shared/env.
ENV_OUT_ROOT="${ENV_OUT_ROOT:-$ENV_ROOT}"
KEY_RE='^([A-Za-z_][A-Za-z0-9_]*)=(.*)$'
# Task environments; each is also the Infisical environment slug.
ENVS="local prod"
SHARED_RE='#.*@shared'

die() {
  echo "error: $*" >&2
  exit 1
}

# Infisical is opt-in: without .infisical.json every env task is a no-op.
require_infisical_config() {
  if [ ! -f "$ENV_ROOT/.infisical.json" ]; then
    echo "Infisical is not configured (no .infisical.json); skipping"
    exit 0
  fi
}

require_infisical_cli() {
  command -v infisical >/dev/null 2>&1 \
    || die "infisical CLI not found; install it: https://infisical.com/docs/cli/overview"
  # A self-hosted instance is named by the domain in .infisical.json; exporting
  # it saves the CLI from warning on every call that it read it from the file.
  if [ -z "${INFISICAL_DOMAIN:-}" ]; then
    INFISICAL_DOMAIN="$(jq -r '.domain // empty' "$ENV_ROOT/.infisical.json")"
    if [ -n "$INFISICAL_DOMAIN" ]; then export INFISICAL_DOMAIN; else unset INFISICAL_DOMAIN; fi
  fi
  require_infisical_auth
}

AUTH_HINT="set INFISICAL_TOKEN, or INFISICAL_UNIVERSAL_AUTH_CLIENT_ID and INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET, in the shell or in mise.local.toml [env]; or run: infisical login"

# Picks credentials from the environment first (the shell or mise.local.toml):
# INFISICAL_TOKEN as is, or a universal-auth machine identity exchanged here
# for one. Without either, falls back to the host `infisical login` session.
# Sets INFISICAL_PROJECT_ID, defaulting to the workspaceId of .infisical.json.
require_infisical_auth() {
  local err
  if [ -n "${INFISICAL_TOKEN:-}" ]; then
    :
  elif [ -n "${INFISICAL_UNIVERSAL_AUTH_CLIENT_ID:-}" ] || [ -n "${INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET:-}" ]; then
    if [ -z "${INFISICAL_UNIVERSAL_AUTH_CLIENT_ID:-}" ] || [ -z "${INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET:-}" ]; then
      die "set both INFISICAL_UNIVERSAL_AUTH_CLIENT_ID and INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET, or neither"
    fi
    err="$(mktemp)"
    if ! INFISICAL_TOKEN="$(infisical login --method=universal-auth --plain --silent 2>"$err")" \
      || [ -z "$INFISICAL_TOKEN" ]; then
      cat "$err" >&2
      rm -f "$err"
      die "infisical universal-auth login failed; check INFISICAL_UNIVERSAL_AUTH_CLIENT_ID and INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET"
    fi
    rm -f "$err"
    export INFISICAL_TOKEN
  elif ! infisical login status --json --silent 2>/dev/null \
    | jq -e 'any(.sessions[]?; .status == "authenticated")' >/dev/null 2>&1; then
    die "no Infisical credentials in the environment and no host login; $AUTH_HINT"
  fi
  INFISICAL_PROJECT_ID="${INFISICAL_PROJECT_ID:-$(jq -r '.workspaceId // empty' "$ENV_ROOT/.infisical.json")}"
  [ -n "$INFISICAL_PROJECT_ID" ] || die "no Infisical project; set INFISICAL_PROJECT_ID or workspaceId in .infisical.json"
}

require_env() { # <env>
  case " $ENVS " in
    *" ${1:-} "*) ;;
    *) die "unknown environment '${1:-}' (environments: ${ENVS// /, })" ;;
  esac
}

# The dotenv file push and check read for <app> in <env>, relative to
# ENV_ROOT. Pull always writes apps/<app>/.env, the only file the apps load.
env_file() { # <env> <app>
  echo "apps/$2/.env.$1"
}

# App names (apps/<name>/ with a .env.example), one per line.
list_apps() {
  local dir
  for dir in "$ENV_ROOT"/apps/*/; do
    if [ -f "$dir.env.example" ]; then
      basename "$dir"
    fi
  done
}

# Dies when an app has a .env.<suffix> file whose suffix is not an
# environment (.env.example, .env.test, .env.override and pull's temp files
# are allowed).
require_supported_env_files() {
  local app file suffix bad=""
  while IFS= read -r app; do
    for file in "$ENV_ROOT/apps/$app"/.env.*; do
      [ -e "$file" ] || continue
      suffix="${file##*/.env.}"
      case "$suffix" in example | test | override | pull.*) continue ;; esac
      case " $ENVS " in *" $suffix "*) continue ;; esac
      bad+="apps/$app/.env.$suffix"$'\n'
    done
  done < <(list_apps)
  [ -z "$bad" ] || die "not supported: $(join_lines "$bad"); env files must be .env.<env> for ${ENVS// /, }"
}

# Sets LINE to a dotenv line without leading whitespace and `export `.
normalize_line() {
  LINE="${1#"${1%%[![:space:]]*}"}"
  LINE="${LINE#export }"
}

# KEY<TAB>shared|local for each key in apps/<app>/.env.example, in file order.
example_keys() {
  local line key rest kind
  while IFS= read -r line || [ -n "$line" ]; do
    normalize_line "$line"
    [[ "$LINE" =~ $KEY_RE ]] || continue
    key="${BASH_REMATCH[1]}"
    rest="${BASH_REMATCH[2]}"
    kind=local
    if [[ "$rest" =~ $SHARED_RE ]]; then
      kind=shared
    fi
    printf '%s\t%s\n' "$key" "$kind"
  done <"$ENV_ROOT/apps/$1/.env.example"
}

# Keys defined in a dotenv file, one per line.
dotenv_keys() {
  local line
  while IFS= read -r line || [ -n "$line" ]; do
    normalize_line "$line"
    if [[ "$LINE" =~ $KEY_RE ]]; then
      printf '%s\n' "${BASH_REMATCH[1]}"
    fi
  done <"$1"
}

# Prints the value of <key> in a dotenv file (the last definition wins).
# Returns 3 when the key is absent; dies on a multi-line quoted value.
dotenv_get() {
  local file="$1" want="$2" line value="" found=0 q
  while IFS= read -r line || [ -n "$line" ]; do
    normalize_line "$line"
    [[ "$LINE" =~ $KEY_RE ]] || continue
    [ "${BASH_REMATCH[1]}" = "$want" ] || continue
    value="${BASH_REMATCH[2]}"
    value="${value#"${value%%[![:space:]]*}"}"
    q="${value:0:1}"
    if [ "$q" = '"' ] || [ "$q" = "'" ]; then
      value="${value:1}"
      case "$value" in
        *"$q"*) value="${value%%"$q"*}" ;;
        *) die "$file: $want has a multi-line or unterminated quoted value, which is not supported" ;;
      esac
    else
      value="${value%%[[:space:]]#*}"
      value="${value%"${value##*[![:space:]]}"}"
    fi
    found=1
  done <"$file"
  [ "$found" = 1 ] || return 3
  printf '%s' "$value"
}

# app<TAB>KEY<TAB>shared|local for every app's .env.example.
all_example_keys() {
  local app key kind
  while IFS= read -r -u 3 app; do
    while IFS=$'\t' read -r -u 4 key kind; do
      printf '%s\t%s\t%s\n' "$app" "$key" "$kind"
    done 4< <(example_keys "$app")
  done 3< <(list_apps)
}

# "apps/a, apps/b": apps whose .env.example declares <key> as <kind>.
apps_with() { # <rows> <key> <kind>
  awk -F'\t' -v k="$2" -v t="$3" '$2 == k && $3 == t { printf "%sapps/%s", (n++ ? ", " : ""), $1 }' <<<"$1"
}

# One line per key that is @shared in one app's .env.example but not another's.
shared_marker_problems() {
  local rows key
  rows="$(all_example_keys)"
  for key in $(cut -f2,3 <<<"$rows" | LC_ALL=C sort -u | cut -f1 | uniq -d); do
    printf '%s is @shared in %s but not in %s\n' "$key" \
      "$(apps_with "$rows" "$key" shared)" "$(apps_with "$rows" "$key" local)"
  done
}

# Joins non-empty lines into "a, b, c".
join_lines() {
  grep . <<<"$1" | paste -sd, - | sed 's/,/, /g'
}

sorted() {
  LC_ALL=C sort -u
}

# Lines of sorted list $1 that are not in sorted list $2.
minus() {
  LC_ALL=C comm -23 <(printf '%s\n' "$1") <(printf '%s\n' "$2") | grep . || true
}

# The Infisical reference an app folder holds for a @shared key.
shared_ref() { # <env> <key>
  # shellcheck disable=SC2016 # a literal Infisical reference, not a shell expansion
  printf '${%s.shared.%s}' "$1" "$2"
}

# Runs the infisical CLI on INFISICAL_PROJECT_ID (stdout only); on failure
# shows its error and what to check.
infisical_run() {
  local out err
  err="$(mktemp)"
  if ! out="$(infisical "$@" --projectId "$INFISICAL_PROJECT_ID" 2>"$err")"; then
    cat "$err" >&2
    rm -f "$err"
    die "infisical $1 $2 failed; check that the Infisical environment exists and the credentials can access it ($AUTH_HINT)"
  fi
  rm -f "$err"
  printf '%s\n' "$out"
}

# Sub-folder names of <path> in <env>, one per line.
folder_names() { # <env> <path>
  local out
  out="$(infisical_run secrets folders get --env "$1" --path "$2" -o json --silent)" || exit 1
  jq -r 'if type == "array" then .[] elif . == null then empty
    else error("unexpected output from infisical secrets folders get") end
    | (.name // .folderName // empty)' <<<"$out"
}

# Walks <path> one folder at a time. With `create`, creates missing folders;
# otherwise returns 1 at the first missing one. CLI errors always exit.
walk_folders() { # <env> <path> [create]
  local env="$1" rest="${2#/}" parent=/ seg names
  while [ -n "$rest" ]; do
    seg="${rest%%/*}"
    if [ "$seg" = "$rest" ]; then rest=""; else rest="${rest#*/}"; fi
    names="$(folder_names "$env" "$parent")" || exit 1
    if ! grep -qxF -- "$seg" <<<"$names"; then
      [ "${3:-}" = create ] || return 1
      infisical_run secrets folders create --env "$env" --path "$parent" --name "$seg" --silent >/dev/null || exit 1
    fi
    parent="${parent%/}/$seg"
  done
}

folder_exists() { walk_folders "$1" "$2"; }

ensure_folder() { walk_folders "$1" "$2" create; }

# Secrets of <env>:<path> as {"KEY": "value"}, with references unexpanded
# unless `expand` is given; {} when the folder does not exist.
remote_object() { # <env> <path> [expand]
  local out expand=false
  if [ "${3:-}" = expand ]; then expand=true; fi
  if ! folder_exists "$1" "$2"; then
    echo '{}'
    return 0
  fi
  out="$(infisical_run export --format=json --env "$1" --path "$2" --expand="$expand" --include-imports=false --secret-overriding=false --silent)" || exit 1
  jq -c 'map({key: (.key // .secretKey), value: (.value // .secretValue)}) | from_entries' <<<"$out"
}
