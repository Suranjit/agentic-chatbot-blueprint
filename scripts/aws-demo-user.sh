#!/usr/bin/env bash
# Create (or reset) the shared demo account of a deployed app stack. Its password is the one the
# stack generated in Secrets Manager, which the API serves to the "Try the demo" button.
# Run through the AWS lane: STAGE=demo scripts/lane.sh aws scripts/aws-demo-user.sh
set -euo pipefail
stage="${STAGE:-dev}"

out() { aws cloudformation describe-stacks --stack-name "$1" \
  --query "Stacks[0].Outputs[?OutputKey=='$2'].OutputValue" --output text; }
pool="$(out "ChatbotData-$stage" UserPoolId)"
user="$(out "ChatbotApp-$stage" DemoUsername)"
tenant="$(out "ChatbotApp-$stage" DemoTenant)"
secret="$(out "ChatbotApp-$stage" DemoPasswordArn)"

if ! aws cognito-idp admin-get-user --user-pool-id "$pool" --username "$user" >/dev/null 2>&1; then
  aws cognito-idp admin-create-user --user-pool-id "$pool" --username "$user" \
    --message-action SUPPRESS --user-attributes "Name=custom:tenant,Value=$tenant" >/dev/null
  echo "created demo user $user (tenant $tenant)"
fi
# The password never goes on a command line: it travels in a private temporary file (the AWS CLI
# on macOS cannot read --cli-input-json from a pipe), removed on exit.
input="$(mktemp)"
chmod 600 "$input"
trap 'rm -f "$input"' EXIT
aws secretsmanager get-secret-value --secret-id "$secret" --query SecretString --output text |
  python3 -I -c 'import json,sys; print(json.dumps({"UserPoolId":sys.argv[1],"Username":sys.argv[2],"Password":sys.stdin.read().strip(),"Permanent":True}))' "$pool" "$user" >"$input"
aws cognito-idp admin-set-user-password --cli-input-json "file://$input"
echo "demo user $user is ready"
