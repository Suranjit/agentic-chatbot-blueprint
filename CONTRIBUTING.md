# Contributing

Thanks for helping. This project is a teaching template, so clarity matters as much as features.

## Ground rules

- Be kind. Everyone here follows the [Code of Conduct](CODE_OF_CONDUCT.md).
- Discuss larger changes first. Open an issue, or a design-proposal discussion, before writing a lot of code. Architectural decisions are recorded as ADRs in [`docs/decisions/`](docs/decisions).
- Report security issues privately. Never open a public issue for one: see [SECURITY.md](SECURITY.md).

## Development setup

```bash
pnpm install
make emulator-up && make deploy-emulator
make check            # lint, typecheck, unit tests, CDK synth: what CI's first job runs
make test-emulator    # contract suite against the emulator: CI's second job
```

You don't need AWS credentials for any of this. `scripts/lane.sh` refuses to run the emulator lane if STS returns any account other than `000000000000`.

## The two-lane rule

Every change that touches AWS behavior must keep **both lanes** truthful:

1. **No endpoints or credentials in code.** The environment decides where requests go.
2. **No `if (emulator)` branches in application code.** If the targets genuinely differ, put the difference behind an interface (`ModelProvider`, `TokenVerifier`, ...) selected by configuration, and record why in an ADR.
3. **New AWS behavior gets a contract test.** If your code relies on a behavior (a condition expression, a redelivery rule, an error code), add a case to `tests/contract/` that asserts it. The case runs against the emulator in CI and against AWS in the AWS lane.
4. **Emulator divergence is evidence, not a workaround.** If a contract test passes on AWS but fails on the emulator, don't weaken the test. Mark it with `it.skipIf(target === 'emulator')` and a link to the upstream emulator issue, and record it in [`docs/emulator-compatibility.md`](docs/emulator-compatibility.md).

## Pull requests

- Keep PRs focused, and include tests.
- Use [Conventional Commits](https://www.conventionalcommits.org/) for titles: `feat(providers): ...`, `fix(infra): ...`.
- CI must be green: lint, typecheck, unit tests, synth, emulator lane, CodeQL and dependency review.
- Maintainers run the AWS lane before a release. You don't need an AWS account to contribute.
- By contributing, you agree that your contributions are licensed under the [Apache-2.0 license](LICENSE).

## Style

- TypeScript `strict`, ES modules, Prettier and ESLint (`pnpm format`, `pnpm lint`).
- Log no prompts, completions, tokens or secrets (spec §13). Tests must not print credentials.
