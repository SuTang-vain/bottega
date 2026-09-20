#!/bin/bash
# The raw record of every run — trajectories, agent logs, verifier output — off the bench
# machine's disk and into S3, one tarball per job, so a run survives the instance.
# Idempotent: a job already in the bucket is skipped. Runs on the bench machine with the
# AWS CLI logged in (`aws login`, or the session's credentials in the environment), or anywhere
# the jobs directory is. Some trial files are root-owned (the agent ran as root): run it with sudo -E.
#
#   ops/archive-jobs.sh                 # every job under jobs/
#   ops/archive-jobs.sh 0918-080856-*   # some
#   BENCH_JOBS=~/umwelt-next/bench/terminal_bench/jobs PREFIX=jobs-next ops/archive-jobs.sh
set -e
BUCKET=${BUCKET:-bottega-bench}
PREFIX=${PREFIX:-jobs}   # a second checkout's jobs go under their own prefix
JOBS=${BENCH_JOBS:-$HOME/umwelt/bench/terminal_bench/jobs}
cd "$JOBS"
aws s3api head-bucket --bucket "$BUCKET" >/dev/null 2>&1 || aws s3 mb "s3://$BUCKET" >/dev/null
have=$(aws s3 ls "s3://$BUCKET/$PREFIX/" | awk '{print $4}')
jobs=("$@"); [ ${#jobs[@]} -eq 0 ] && jobs=(*)
for job in "${jobs[@]}"; do
  [ -d "$job" ] || continue
  name="$job.tar.zst"
  if grep -qx "$name" <<<"$have"; then echo "have $name"; continue; fi
  tar -cf - "$job" | zstd -q -T0 -3 | aws s3 cp - "s3://$BUCKET/$PREFIX/$name" --only-show-errors
  echo "put  $name ($(aws s3 ls "s3://$BUCKET/$PREFIX/$name" | awk '{printf "%.0f MB", $3/1e6}'))"
done
# Beside the jobs: the board's annotations, and the machine's run logs and suites.
[ -f board-notes.json ] && aws s3 cp board-notes.json "s3://$BUCKET/$PREFIX/board-notes.json" --only-show-errors
if [ -d "$HOME/bench-logs" ]; then
  tar -C "$HOME" -cf - bench-logs | zstd -q -T0 -3 | aws s3 cp - "s3://$BUCKET/bench-logs-$(date -u +%Y%m%d).tar.zst" --only-show-errors
fi
# What is there, beside the tarballs.
aws s3 ls "s3://$BUCKET/$PREFIX/" | awk '{print $4, $3}' > /tmp/manifest.txt
aws s3 cp /tmp/manifest.txt "s3://$BUCKET/$PREFIX/MANIFEST.txt" --only-show-errors
echo "$(grep -c "tar.zst" /tmp/manifest.txt) jobs in s3://$BUCKET/jobs/"
