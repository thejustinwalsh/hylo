#!/bin/bash
set -eu
cd "$(dirname "$0")"
for run in probe:plain-1 probe-fast:fast-1 probe-fast:fast-2 probe:plain-2; do
  executable=${run%:*}
  log=${run#*:}
  HYLO_CLOCK=cpu "./$executable" > "$log.log"
done
python3 summarize.py
