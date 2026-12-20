# 2. Scripted and Ollama locally, Bedrock on AWS

Accepted, 2026-12-12.

**Problem:** Bedrock streaming and tool use don't work reliably on the emulator, and tests need predictable answers.

**Decision:** One `ModelProvider` interface, chosen by `MODEL_PROVIDER`:

| Provider   | Where    | Use                      |
| ---------- | -------- | ------------------------ |
| `scripted` | Both     | Predictable test answers |
| `ollama`   | Local    | A real local model       |
| `bedrock`  | AWS only | Production               |

Every provider passes the same conformance tests.

**Result:** CI never needs model access. Bedrock is tested only on AWS.
