#!/usr/bin/env bash
set -euo pipefail

# 3 * (70s + 5s kill grace) + 2s + 4s = 231s, below the 4 minute step limit.
# timeout signals the whole process group, including apt/dpkg children. Never
# delete lock files: the kernel releases locks when their owner exits.
for attempt in 1 2 3; do
  if timeout --kill-after=5s 70s bash -euo pipefail -c '
    export DEBIAN_FRONTEND=noninteractive
    apt_options=(-o Acquire::Retries=0 -o Acquire::http::Timeout=15 -o Acquire::https::Timeout=15 -o DPkg::Lock::Timeout=10)
    # A killed install may leave unpacked packages or pending configuration.
    # Repair within the same attempt budget before doing more package work.
    dpkg --configure -a || apt-get "${apt_options[@]}" -f install -y --no-install-recommends
    apt-get "${apt_options[@]}" -o APT::Update::Error-Mode=any update
    apt-get "${apt_options[@]}" install -y --no-install-recommends "$@"
  ' apt-install "$@"; then
    exit 0
  fi
  echo "::warning::apt attempt ${attempt}/3 failed or timed out."
  if [ "$attempt" -lt 3 ]; then
    sleep "$((attempt * 2))"
  fi
done
echo "::error::Unable to install $* after three bounded attempts."
exit 1
