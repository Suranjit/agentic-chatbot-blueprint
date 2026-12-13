## What and why

<!-- One or two sentences. Link the issue: Closes #123 -->

## How it was tested

- [ ] `make check` (lint, typecheck, unit tests, synth)
- [ ] `make test-emulator` (contract suite on AWS Emulator)
- [ ] AWS lane, if this changes AWS behavior or infrastructure (maintainers can run it)

## Two-lane checklist

- [ ] No endpoints, accounts or credentials in code
- [ ] No emulator-only branches in application code (lane differences live behind a port, with an ADR)
- [ ] New AWS behavior the code relies on has a case in `tests/contract/`
- [ ] No prompts, completions or secrets in logs or test output
- [ ] Docs, ADRs and `CHANGELOG.md` are updated where relevant
