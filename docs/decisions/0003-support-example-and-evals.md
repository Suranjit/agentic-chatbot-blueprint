# 3. A Tier 2/3 support agent, graded on real runbooks

Accepted, 2026-12-20.

**Problem:** The example should be a realistic agent with an eval suite that ships with the repo. No permissively licensed dataset of real Tier 2/3 support tickets exists: public ticket datasets are synthetic, non-commercial (CC-BY-NC) or both.

**Decision:**

- The example is a Kubernetes support assistant. Its knowledge base is the [Prometheus Operator runbooks](https://github.com/prometheus-operator/runbooks) (Apache-2.0), vendored unmodified at a pinned commit.
- Our own scenarios, each built on one runbook, are graded by deterministic checks, so they run in CI with the scripted model and score real models the same way.
- For a public benchmark we run [τ²-bench](https://github.com/sierra-research/tau2-bench) telecom (MIT) on demand with its official harness, unchanged and pinned, instead of porting it.

**Result:** Real, licensed content and a reproducible score, with no model access needed in CI. The tickets are fictional; the runbooks and the benchmark are not.
