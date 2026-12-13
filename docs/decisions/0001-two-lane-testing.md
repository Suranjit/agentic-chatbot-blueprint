# 1. Test the same code in an emulator lane and an AWS lane

- Status: accepted
- Date: 2026-12-12

## Context

Contributors and adopters need to run and test a realistic AWS application without an AWS account. But an emulator is not AWS, and a passing local test proves nothing about production unless the emulator is faithful for the exact behaviors the code relies on.

## Decision

- **Two lanes, one codebase.** The emulator lane runs on AWS Emulator and needs no credentials. The AWS lane runs in a sandbox account, using GitHub OIDC in CI.
- **Lane selection is environmental.** The environment (`scripts/lane.sh`) decides where requests go. Code never contains an endpoint, an account or an emulator branch. Each lane checks its account with STS before it runs anything.
- **The contract suite is the source of truth.** The AWS behaviors the design depends on are pinned as executable tests in `tests/contract/`, which run in both lanes. A divergence becomes a failing test and an upstream emulator issue, not a silent difference.
- **One deployment path.** The same CDK app deploys to both targets with `cdk deploy`.

## Consequences

- The emulator lane runs on every PR and is fast and free. The AWS lane runs nightly and before releases, because it costs money and needs a maintainer-owned account.
- Behavior the emulator can't provide must go behind a port with lane-specific adapters (see ADR 0002). That is a visible, reviewed exception.
- The emulator keeps state in memory only, so each CI run starts it fresh and deploys from scratch.
