#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d)
mkdir -p "$tmp"/bench/{src,proofs}
echo "pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic" > "$tmp/bench/proofs/Lib.antt"
check() {
  sed "$2" main.rt > "$tmp/bench/src/main.rt"
  rc=0
  rattle-run --proved --threads 2 "$tmp/bench" > "$tmp/log" 2>&1 || rc=$?
  echo "$1 rc=$rc"
  if [ "$1" = baseline ]; then
    if [ "$rc" != 0 ]; then cat "$tmp/log"; exit 1; fi
  else
    test "$rc" = 1
    grep -F "has goals that its tactic doesn't prove" "$tmp/log" || { cat "$tmp/log"; exit 1; }
  fi
}
check baseline ''
check same 's/same && / /;s/ && same$//'
check unique 's/unique && / /;s/ && unique$//'
check ordered 's/ordered && / /;s/ && ordered$//'
check complete 's/complete && / /;s/ && complete$//'
check clear 's/clear && / /;s/ && clear$//'
check fresh 's/fresh && / /;s/ && fresh$//'
check deny 's/    same && .*/    false/'
