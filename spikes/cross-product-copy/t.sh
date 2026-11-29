#!/bin/sh
# usage: ./t.sh <step> [k=v ...]   -> saves evidence/<NN>-<step>.json and prints it
set -e
cd "$(dirname "$0")"
step="$1"; shift
q="step=$step&token=$(cat .spike-token)"
for kv in "$@"; do q="$q&$kv"; done
n=$(ls evidence/*.json 2>/dev/null | wc -l | tr -d ' ')
out=$(printf "evidence/%02d-%s.json" "$((n+1))" "$step")
curl -sS -m 70 "$(cat .spike-url)?$q" -o "$out" -w "HTTP %{http_code} in %{time_total}s\n"
cat "$out"
