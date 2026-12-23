#!/usr/bin/env bash
# _lib.sh — sourced by the tasks that drive the dev Docker stack.

# When sourced, set -e etc. belong to the caller; this library only uses
# parameter expansion so it is safe under any shell settings.

# Repo root (this file lives at <root>/mise/tasks/_lib.sh).
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export PROJECT_ROOT

# True when any of the colon-separated compose files defines service <svc>.
compose_defines_service() {
    local list="$1" svc="$2" file
    local IFS=':'
    for file in $list; do
        grep -qE "^  ${svc}:" "$PROJECT_ROOT/$file" 2>/dev/null && return 0
    done
    return 1
}

# Print the dev stack's COMPOSE_FILE value. A port file is included only when
# its HOST_MACHINE_<SVC>_PORT variable is set and not the literal "false", and
# only when the stack defines that service.
compose_files() {
    local files="docker-compose.yml:docker-compose.override.yml"

    local f svc var val
    for f in .docker/compose/ports/*.yml; do
        [ -f "$f" ] || continue
        svc="$(basename "$f" .yml)"
        var="HOST_MACHINE_$(printf '%s' "$svc" | tr '[:lower:]' '[:upper:]')_PORT"
        eval "val=\"\${$var:-}\""
        [ -n "$val" ] && [ "$val" != "false" ] || continue
        # Only publish a port for a service this stack defines.
        if compose_defines_service "$files" "$svc"; then
            files="$files:$f"
        fi
    done
    printf '%s\n' "$files"
}

# Export HOST_UID/HOST_GID/HOME/TZ for the compose files. TZ is derived from
# the /etc/localtime symlink when unset, and fails loudly when it can't be.
export_docker_env() {
    HOST_UID="${HOST_UID:-$(id -u)}"
    HOST_GID="${HOST_GID:-$(id -g)}"
    export HOST_UID HOST_GID

    if [ -z "${TZ:-}" ]; then
        local resolved
        if ! resolved="$(readlink /etc/localtime 2>/dev/null)"; then
            printf 'error: cannot determine timezone: TZ is unset and /etc/localtime cannot be read\n' >&2
            return 1
        fi
        TZ="${resolved#*zoneinfo/}"
        if [ -z "$TZ" ] || [ "$TZ" = "$resolved" ]; then
            printf 'error: cannot determine timezone: /etc/localtime resolves to %s\n' "$resolved" >&2
            return 1
        fi
    fi
    export TZ HOME
}

# Return 0 when the named compose project has at least one running container.
stack_running() {
    local project="${1:-}"
    [ -n "$project" ] || return 1
    local out
    out="$(docker ps --filter "label=com.docker.compose.project=$project" --filter "status=running" -q 2>/dev/null)" || return 1
    [ -n "$out" ]
}

# Return 0 when a host port is published and currently LISTENing.
host_port_in_use() {
    local port="${1:-}"
    [ -n "$port" ] && [ "$port" != "false" ] || return 1
    lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1
}
