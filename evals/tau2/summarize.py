"""Summarize a tau2-bench run directory as report.md (stdlib only)."""
import json
import sys
from pathlib import Path


def simulations(node):
    """Yield every simulation record (a dict with reward_info) found in the results."""
    if isinstance(node, dict):
        if "reward_info" in node and "task_id" in node:
            yield node
            return
        for v in node.values():
            yield from simulations(v)
    elif isinstance(node, list):
        for v in node:
            yield from simulations(v)


def main(out_dir: str, agent: str, user: str) -> None:
    out = Path(out_dir)
    files = sorted(out.rglob("results.json")) + sorted(out.rglob("simulations/*.json"))
    sims = [s for f in files for s in simulations(json.loads(f.read_text()))]
    if not sims:
        sys.exit(f"tau2: no simulations found under {out}")
    rows, passed = [], 0
    for s in sims:
        reward = float((s.get("reward_info") or {}).get("reward") or 0)
        ok = reward >= 1.0
        passed += ok
        rows.append(f"| {'✅' if ok else '❌'} | {s['task_id']} | {reward:g} | {s.get('termination_reason', '')} |")
    score = round(100 * passed / len(sims), 1)
    report = "\n".join(
        [
            "# τ²-bench telecom report",
            "",
            f"- Agent model: {agent}",
            f"- User simulator: {user}",
            f"- Tasks passed: **{passed}/{len(sims)} ({score}%)**",
            "- Source: [sierra-research/tau2-bench](https://github.com/sierra-research/tau2-bench) (MIT)",
            "",
            "| | Task | Reward | Ended by |",
            "| --- | --- | --- | --- |",
            *rows,
            "",
        ]
    )
    (out / "report.md").write_text(report)
    print(f"\n{passed}/{len(sims)} tasks passed ({score}%)\nReport: {out / 'report.md'}")


if __name__ == "__main__":
    main(*sys.argv[1:4])
