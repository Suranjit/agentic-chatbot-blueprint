# Emulator compatibility

Last run 2026-12-20: AWS Emulator v1.0.1340, and AWS in `us-east-1`.

| Behavior                               | Service         | Emulator         | AWS                         |
| -------------------------------------- | --------------- | ---------------- | --------------------------- |
| CDK bootstrap, deploy, destroy         | CloudFormation  | ✅               | ✅                          |
| Duplicate and busy-session detection   | DynamoDB        | ✅ 3/3           | ✅ 3/3                      |
| Fenced lease                           | DynamoDB        | ✅ 6/6           | ✅ 4/4 (2 new: not run yet) |
| Journal paging and index queries       | DynamoDB        | ✅ 3/3           | ✅ 3/3                      |
| Long poll, redelivery, DLQ, visibility | SQS             | ✅ 4/4           | ✅ 4/4                      |
| Exact round trip, versioning           | S3              | ✅ 2/2           | ✅ 2/2                      |
| Read a generated secret                | Secrets Manager | ✅ 1/1           | ✅ 1/1                      |
| Sign-in and token verification         | Cognito         | ✅ 3/3           | ✅ 3/3                      |
| Streaming and tool use                 | Bedrock         | Not used locally | ✅ 2/2 (Nova Lite)          |

## Known differences

- **Bedrock:** not reliable on the emulator, so local runs use a scripted model or Ollama.
- **Cognito issuer:** AWS Emulator 1.0.1502 signs tokens with its own endpoint as issuer (`https://127.0.0.1:9297/<pool>`), not the AWS one. `@chatbot/auth` accepts that issuer only when an emulator endpoint is configured; on AWS only the real issuer passes.
- **Cognito keys:** tokens name the real AWS issuer, but the emulator serves the keys itself. Since 1.0.1340 its discovery document also names the emulator URL as issuer. `@chatbot/auth` fetches keys only from the configured endpoint and still checks tokens against the real issuer, so no request leaks to real AWS.
- **Cognito MFA (workaround):** AWS Emulator 1.0.1340 fails to deploy a user pool with authenticator-app-only MFA. The emulator lane turns MFA off until this is fixed; AWS keeps it on.
- **S3:** very large single uploads (32 MiB) fail. The template keeps objects small.

Re-run the checks after each emulator release and update this page.
