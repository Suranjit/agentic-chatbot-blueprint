# Repository settings checklist

These settings live in GitHub, not in the code. Apply them when the repository is created.

## Before making the repository public

- [ ] Replace `OWNER` in the `README.md` badges and set `.github/CODEOWNERS`.
- [ ] Set the enforcement contact in `CODE_OF_CONDUCT.md` (`[INSERT CONTACT METHOD]`).
- [ ] Enable **private vulnerability reporting** (Settings → Security). `SECURITY.md` relies on it.

## Branch protection (ruleset on `main`)

- [ ] Require a pull request with 1 approval, and dismiss stale approvals.
- [ ] Require review from code owners.
- [ ] Require these status checks:
  - `Lint, typecheck, unit tests, synth`
  - `Emulator lane (deploy + contract tests)`
  - `analyze` (CodeQL)
  - `review` (dependency review)
- [ ] Require branches to be up to date, and require linear history.
- [ ] Block force pushes and deletions.
- [ ] Enable the merge queue (CI already runs on `merge_group`).

## Security and analysis

- [ ] Turn on Dependabot alerts and security updates.
- [ ] Turn on secret scanning and push protection.
- [ ] Set CodeQL to "advanced", since the workflow is in the repository.

## Actions

- [ ] Set the default `GITHUB_TOKEN` permissions to read-only.
- [ ] Require approval for workflows from first-time contributors.
- [ ] Create the `aws-sandbox` environment:
  - required reviewers: the maintainers
  - variables: `AWS_REGION`, plus `BEDROCK_MODEL_ID` (optional)
  - secret: `AWS_SANDBOX_ROLE_ARN`

## AWS sandbox account (AWS lane)

- [ ] Use a dedicated account. Never share it with production.
- [ ] Add a GitHub OIDC identity provider, and a role whose trust policy is limited to `repo:<owner>/agentic-chatbot-template:environment:aws-sandbox`.
- [ ] Give the role permissions limited to CDK deploy (assume the `cdk-*` bootstrap roles) and to the test calls: DynamoDB, SQS, S3, Secrets Manager, Cognito admin user operations, and `bedrock:InvokeModelWithResponseStream`.
- [ ] Set an AWS Budgets alarm on the account.
