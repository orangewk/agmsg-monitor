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
check unknown 's/paired && opt/opt/'
check consent 's/paired && opt/paired/'
check listener 's/tail && paired/paired/'
check denyphone 's/pc || (tail && paired && opt)/pc/'
check origin 's/ && trusted && direct/ \&\& direct/'
check retry 's/!cached && //'
check duplicate 's/!visible && //'
check partial 's/ && model_ok$//'
check stall 's/(!matched || ambiguous)/false/'
