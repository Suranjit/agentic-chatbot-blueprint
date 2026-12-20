# Repository settings

GitHub settings to apply when the repository is created.

## Before going public

- [ ] Replace `OWNER` in `README.md` and set `.github/CODEOWNERS`.
- [ ] Set the contact in `CODE_OF_CONDUCT.md`.
- [ ] Enable private vulnerability reporting.

## Branch protection on `main`

- [ ] Require a pull request with 1 approval from a code owner.
- [ ] Require checks: `Lint, typecheck, unit tests, synth`, `Emulator lane (deploy + contract tests)`, `analyze`, `review`.
- [ ] Require linear history; block force pushes and deletions.

## Security

- [ ] Enable Dependabot alerts, secret scanning and push protection.
- [ ] Set `GITHUB_TOKEN` to read-only by default.

## AWS sandbox

- [ ] Use a dedicated account with a budget alarm.
- [ ] Add a GitHub OIDC role trusted only by `repo:<owner>/agentic-chatbot-blueprint:environment:aws-sandbox`.
- [ ] Create the `aws-sandbox` environment: secret `AWS_SANDBOX_ROLE_ARN`, variables `AWS_REGION` and `BEDROCK_MODEL_ID`.
