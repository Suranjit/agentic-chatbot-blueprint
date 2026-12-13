# AWS Emulator compatibility evidence

This file records what the template relies on and the evidence that AWS Emulator provides it. Two kinds of evidence are kept apart:

1. **Upstream compatibility check:** traces from the emulator's evaluation suite, matched strictly to the template's exact settings. The verdict is binary, and anything not proven is "WILL NOT WORK".
2. **This repository's contract suite:** [`tests/contract/`](../tests/contract), run on the emulator in CI and on AWS in the AWS lane.

## Snapshot: 2026-12-13, AWS Emulator v1.0.1217

- Score report: commit `52a5b51`, scored `2026-12-13T03:29Z`, sha256 `d43f3cbd7c1d2e9b35186b679c00b28fb47afd3729e74573f8333f2a2059fc75`.
- Corpus commit: `763441b`.
- Contract suite: 20/20 passed on the emulator. The AWS lane has not run yet.

| Behavior the template relies on                                                                               | Operation                                | Upstream check                                                               | Contract suite (emulator)                                                         |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `cdk bootstrap` + first `cdk deploy`                                                                          | cloudformation:ExecuteChangeSet (CREATE) | WILL WORK                                                                    | bootstrap + deploy succeeded                                                      |
| Admission: duplicate key at the receipt index, busy slot at the slot index (condition on a non-key attribute) | dynamodb:TransactWriteItems              | UNVERIFIED (two traces downgraded on quote formatting)                       | ✅ 3/3                                                                            |
| Fenced lease: `attribute_not_exists OR fence < :f`, `ALL_NEW`, stale rejection, single terminal commit        | dynamodb:UpdateItem                      | UNVERIFIED (no exact-combination trace)                                      | ✅ 4/4                                                                            |
| Journal paging after a cursor, newest-first, GSI `begins_with`                                                | dynamodb:Query                           | UNVERIFIED (no exact-combination trace)                                      | ✅ 3/3                                                                            |
| Long poll, redelivery after visibility timeout, DLQ after 3 receives                                          | sqs:ReceiveMessage                       | UNVERIFIED (no exact-settings trace)                                         | ✅ 3/3                                                                            |
| Lease renewal hides an in-flight message                                                                      | sqs:ChangeMessageVisibility              | WILL WORK                                                                    | ✅ 1/1                                                                            |
| Byte-exact round trip, versioned overwrite                                                                    | s3:PutObject                             | FAILING_TRACE (32 MiB single put). The template caps objects well below that | ✅ 2/2                                                                            |
| Generated tool credential                                                                                     | secretsmanager:GetSecretValue            | WILL WORK                                                                    | ✅ 1/1                                                                            |
| Sign-in, RS256 verification, tamper rejection                                                                 | cognito-idp:InitiateAuth                 | FAILING_TRACE (JWKS verification trace)                                      | ✅ 3/3 (see note)                                                                 |
| Streaming answer                                                                                              | bedrock-runtime:ConverseStream           | FAILING_TRACE                                                                | not used on the emulator ([ADR 0002](decisions/0002-model-providers-per-lane.md)) |
| Tool-use round trip                                                                                           | bedrock-runtime:Converse + toolConfig    | FAILING_TRACE                                                                | not used on the emulator ([ADR 0002](decisions/0002-model-providers-per-lane.md)) |

### Note: Cognito JWKS on the emulator

The emulator signs ID tokens with the **real** issuer (`https://cognito-idp.<region>.amazonaws.com/<pool>`). It serves OIDC discovery and the JWKS **itself**, at `${AWS_ENDPOINT_URL}/<pool>/.well-known/...`.

A verifier that builds the JWKS URL from `iss` therefore calls the public Cognito host, and gets a 404. That is an accidental request to real AWS. `@chatbot/auth` always finds the keys through discovery on the configured endpoint, and checks that the discovery document names the expected issuer.

### Spike observations beyond the contract suite

- **UPDATE change sets work.** The upstream check had no direct trace for an executed UPDATE change set. In the spike, two consecutive `cdk deploy` runs on the emulator each reached `UPDATE_COMPLETE`: one disabled password auth, the other re-enabled it. The app client's `ExplicitAuthFlows` changed accordingly.
- **The lane guards work.** `scripts/lane.sh aws` refuses to run while `AWS_ENDPOINT_URL` is set. The contract suite refuses `TARGET=aws` when STS returns the emulator account.

### Not yet covered

- The AWS-lane results for everything above, pending the first sandbox run.

## Reproducing the upstream check

The check follows the AWS Emulator skill's compatibility-check procedure. Re-run it after each emulator release, and update this file with the new tag, report hash and results.
