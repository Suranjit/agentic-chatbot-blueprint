# 1. Same code locally and on AWS

Accepted, 2026-12-12.

**Problem:** A local test proves nothing about AWS unless the emulator behaves the same.

**Decision:**

- One codebase and one CDK app for both targets.
- The environment picks the target; code has no endpoints.
- Contract tests run on both, so any difference fails a test.

**Result:** Local tests run on every PR at no cost. AWS tests run nightly in a sandbox account.
