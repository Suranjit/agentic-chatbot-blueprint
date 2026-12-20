# Emulator compatibility

Tested on AWS Emulator v1.0.1217 (2026-12-13). Contract tests: 20/20 pass on the emulator. Not yet run on AWS.

| Behavior                               | Service         | Result           |
| -------------------------------------- | --------------- | ---------------- |
| CDK bootstrap, deploy, update          | CloudFormation  | ✅               |
| Duplicate and busy-session detection   | DynamoDB        | ✅ 3/3           |
| Fenced lease                           | DynamoDB        | ✅ 4/4           |
| Journal paging and index queries       | DynamoDB        | ✅ 3/3           |
| Long poll, redelivery, DLQ, visibility | SQS             | ✅ 4/4           |
| Exact round trip, versioning           | S3              | ✅ 2/2           |
| Read a generated secret                | Secrets Manager | ✅ 1/1           |
| Sign-in and token verification         | Cognito         | ✅ 3/3           |
| Streaming and tool use                 | Bedrock         | Not used locally |

## Known differences

- **Bedrock:** not reliable on the emulator, so local runs use a scripted model or Ollama.
- **Cognito keys:** tokens name the real AWS issuer, but the emulator serves the keys itself. `@chatbot/auth` fetches them from the configured endpoint, so no request leaks to real AWS.
- **S3:** very large single uploads (32 MiB) fail. The template keeps objects small.

Re-run the checks after each emulator release and update this page.
