#!/usr/bin/env bash
# Run a command in one test lane, with the environment that lane requires.
#
#   scripts/lane.sh emulator <command...>   # AWS Emulator on 127.0.0.1 (no AWS account needed)
#   scripts/lane.sh aws      <command...>   # a real AWS account (your profile / CI role)
#
# The emulator lane loads the emulator env file (endpoint, per-run credentials, CA) and clears
# every real credential variable. The AWS lane refuses to run with an emulator endpoint set.
# Both verify the account with STS before running anything.
set -euo pipefail

lane="${1:-}"; shift || true
[ $# -gt 0 ] || { sed -n '2,9p' "$0"; exit 2; }

case "$lane" in
  emulator)
    env_file="${HOME}/.aws/emulator/${EMULATOR_PORT:-9297}.env"
    [ -f "$env_file" ] || { echo "no $env_file: run 'make emulator-up' first" >&2; exit 1; }
    # shellcheck disable=SC1090
    . "$env_file"
    account="$(aws sts get-caller-identity --query Account --output text)"
    if [ "$account" != "000000000000" ]; then
      echo "refusing: emulator lane resolved account $account, not 000000000000" >&2
      exit 1
    fi
    export CDK_DEFAULT_ACCOUNT="$account" CDK_DEFAULT_REGION="$AWS_REGION"
    ;;
  aws)
    if [ -n "${AWS_ENDPOINT_URL:-}" ]; then
      echo "refusing: AWS_ENDPOINT_URL is set ($AWS_ENDPOINT_URL); open a fresh shell for the AWS lane" >&2
      exit 1
    fi
    export TARGET=aws
    account="$(aws sts get-caller-identity --query Account --output text)"
    if [ "$account" = "000000000000" ]; then
      echo "refusing: AWS lane resolved the emulator account" >&2
      exit 1
    fi
    region="${AWS_REGION:-$(aws configure get region || true)}"
    [ -n "$region" ] || { echo "set AWS_REGION for the AWS lane" >&2; exit 1; }
    export AWS_REGION="$region" CDK_DEFAULT_ACCOUNT="$account" CDK_DEFAULT_REGION="$region"
    echo "AWS lane: account $account, region $region" >&2
    ;;
  *)
    sed -n '2,9p' "$0"; exit 2
    ;;
esac

exec "$@"
