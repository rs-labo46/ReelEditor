#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
mode="${1:-report}"
case "$mode" in report|check) ;; *) echo 'Usage: bash coverage.sh [report|check]' >&2; exit 2;; esac
if [[ "$mode" == check && -z "${REELEDITOR_TEST_DATABASE_URL:-}" ]]; then
  echo 'Strict coverage requires the isolated PostgreSQL test database.' >&2
  exit 2
fi
rm -f coverage.out coverage.html coverage.txt
go test -count=1 -covermode=atomic -coverpkg=./... -coverprofile=coverage.out ./...
go tool cover -func=coverage.out | tee coverage.txt
go tool cover -html=coverage.out -o coverage.html
if [[ "$mode" == check ]]; then
  # Check actual statement counters; rounded total percentages can hide uncovered statements.
  awk 'NR>1 && $2>0 {n+=$2; if($3==0){missing+=$2; print "UNCOVERED " $0}} END {if(n==0 || missing>0){printf "FAIL: %d uncovered statements of %d\n",missing,n; exit 1} print "PASS: all measured statements executed"}' coverage.out
fi
