#!/usr/bin/env bash
# Delete every object version and delete marker in the stack's docs bucket, so
# `cdk destroy` can remove it. Run through scripts/lane.sh, which picks the target.
#
#   scripts/lane.sh aws scripts/empty-bucket.sh   # STAGE defaults to dev
set -euo pipefail

STACK="ChatbotData-${STAGE:-dev}"
BUCKET="$(aws cloudformation describe-stacks --stack-name "$STACK" \
  --query "Stacks[0].Outputs[?OutputKey=='BucketName'].OutputValue" --output text 2>/dev/null || true)"
if [ -z "$BUCKET" ] || [ "$BUCKET" = "None" ]; then
  echo "no bucket output on $STACK; nothing to empty"
  exit 0
fi

deleted=0
while :; do
  batch="$(aws s3api list-object-versions --bucket "$BUCKET" --max-items 500 --output json |
    jq -c '{Objects: ([.Versions[]?, .DeleteMarkers[]?] | map({Key, VersionId})), Quiet: true}')"
  count="$(jq '.Objects | length' <<<"$batch")"
  [ "$count" -eq 0 ] && break
  aws s3api delete-objects --bucket "$BUCKET" --delete "$batch" >/dev/null
  deleted=$((deleted + count))
done
echo "emptied $BUCKET ($deleted object versions deleted)"
