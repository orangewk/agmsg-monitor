#!/usr/bin/env bash
# Run in a disposable cloud workspace.
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d)
mkdir -p "$tmp"/bench/{src,proofs}
echo "pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic" > "$tmp/bench/proofs/Lib.antt"
check() {
  sed "$2" main.rt > "$tmp/bench/src/main.rt"
  if rattle-run --proved --threads 2 "$tmp/bench" > "$tmp/log" 2>&1; then
    echo "$1 accepted rc=0"
    test "$1" = baseline
  else
    echo "$1 rejected rc=$?"
    grep -F "has goals that its tactic doesn't prove" "$tmp/log" || { cat "$tmp/log"; exit 1; }
    test "$1" != baseline
  fi
}
check baseline ''
check old 's/codex && before15/codex \&\& before3/'
check lost 's/same && older/same/'
check changed 's/same && older/older/'
check forever 's/codex && before15/codex/'
check empty 's/fresh && !/!/'
