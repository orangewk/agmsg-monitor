#!/usr/bin/env bash
# Run from an isolated copy of agmsg with a fresh, disposable test team.
set -euo pipefail
: "${SKILL_DIR:?Set SKILL_DIR to a disposable agmsg copy}"
[[ "$PWD" = "$SKILL_DIR" && "$HOME" = "$PWD" && "$AGMSG_STORAGE_PATH" = "$PWD/db" ]] || exit 2
[[ -f "$PWD/.disposable-test" ]] || exit 2
unset CODEX_THREAD_ID CLAUDE_PID
export CLAUDE_CODE_ENTRYPOINT=claude-desktop AGMSG_SELF_NAME=on
export CLAUDE_CODE_SESSION_ID=00000000-0000-4000-8000-000000000123
source scripts/lib/resolve-project.sh
source scripts/lib/actas-lock.sh
source scripts/lib/role-session.sh
[[ "$(agmsg_normalize_project_path '//server////dir/')" = '//server/dir' ]]
[[ "$(agmsg_normalize_project_path 'c:\path with spaces\\sub\')" = 'C:/path with spaces/sub' ]]
[[ "$(agmsg_find_registered_project_variant $'C:/dev/a\nC:/dev/a b' '/c/dev/a b')" = 'C:/dev/a b' ]]
if agmsg_find_registered_project_variant "$HOME" "$HOME"; then exit 1; fi
if agmsg_find_registered_project_variant 'C:/' '/c/'; then exit 1; fi
(
  agmsg_agent_pid() { echo 123; }
  agmsg_read_project_marker() { echo marker; }
  mkdir -p run
  touch run/proj.123.project
  [[ "$(agmsg_resolve_project "$PWD" claude-code latency)" = marker ]]
)
echo 'PASS paths and marker priority'
./scripts/join.sh latency alpha codex "$PWD"
./scripts/join.sh latency beta claude-code "$PWD"
./scripts/inbox.sh latency beta
first="$(agmsg_role_session_named latency beta)"
[[ "$first" == *"$CLAUDE_CODE_SESSION_ID"* ]]
rec="$(agmsg_spawn_path latency beta)"
[[ "$(cat "$rec")" == *"$CLAUDE_CODE_SESSION_ID"* ]]
before="$(stat -c %y "$rec")"
[[ "$(./scripts/inbox.sh latency beta)" = 'No new messages.' ]]
[[ "$before" = "$(stat -c %y "$rec")" ]]
echo 'PASS unchanged desktop placement'
export CLAUDE_CODE_SESSION_ID=00000000-0000-4000-8000-000000000456
./scripts/inbox.sh latency beta
[[ "$(agmsg_role_session_named latency beta)" == *"$CLAUDE_CODE_SESSION_ID"* ]]
[[ "$(cat "$rec")" == *"$CLAUDE_CODE_SESSION_ID"* ]]
echo 'PASS changed desktop session'
env -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SESSION_ID ./scripts/send.sh latency alpha beta synthetic
[[ "$(./scripts/inbox.sh latency beta)" == *'alpha: synthetic'* ]]
[[ "$(./scripts/inbox.sh latency beta)" = 'No new messages.' ]]
echo 'PASS delivery and read state'
