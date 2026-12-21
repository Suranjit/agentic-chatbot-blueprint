"""
A small local HTTP service around the τ²-bench telecom environment (Sierra Research, MIT).

Each chat session gets its own telecom environment, set up from one τ²-bench task. The chatbot's
worker calls the agent tools here; the person playing the customer calls the phone (user) tools
from the web app. Every call is recorded, so the session can be scored with τ²-bench's own
environment evaluator, exactly as `tau2 run` scores it.

Run it with tau2-bench's virtualenv (see scripts/tau2-bridge.sh). Loopback only, no auth: the
API in front of it checks who owns each session.
"""

import json
import os
import re
import sys
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# Import tau2 from its checkout (TAU2_SRC), not through the venv's editable-install .pth file:
# on macOS that file can carry the "hidden" flag, which Python 3.12.10+ skips.
if os.environ.get("TAU2_SRC"):
    sys.path.insert(0, os.environ["TAU2_SRC"])

from tau2.agent.llm_agent import AGENT_INSTRUCTION, SYSTEM_PROMPT
from tau2.data_model.message import AssistantMessage, ToolCall, UserMessage
from tau2.domains.telecom.environment import get_environment_manual_policy, get_tasks_small
from tau2.evaluator.evaluator_env import EnvironmentEvaluator

TASKS = {t.id: t for t in get_tasks_small()}
SESSION_KEY = re.compile(r"^[A-Za-z0-9_:-]{1,140}$")
MAX_SESSIONS = 500


def new_env():
    return get_environment_manual_policy()


_template = new_env()
POLICY = SYSTEM_PROMPT.format(domain_policy=_template.get_policy(), agent_instruction=AGENT_INSTRUCTION)


def schema(tool) -> dict:
    fn = tool.openai_schema["function"]
    return {"name": fn["name"], "description": fn.get("description", ""), "parameters": fn.get("parameters", {})}


AGENT_TOOLS = [schema(t) for t in _template.get_tools()]
USER_TOOLS = [schema(t) for t in _template.get_user_tools()]
AGENT_TOOL_NAMES = {t["name"] for t in AGENT_TOOLS}
USER_TOOL_NAMES = {t["name"] for t in USER_TOOLS}


def _titles() -> dict:
    """Number tasks per issue type ("Mobile data issue 3"): the task ids name the fault."""
    counts, out = {}, {}
    for t in TASKS.values():
        issue = t.id.split("]")[0].lstrip("[").replace("_", " ")
        counts[issue] = counts.get(issue, 0) + 1
        out[t.id] = f"{issue[:1].upper()}{issue[1:]} {counts[issue]}"
    return out


TITLES = _titles()


def scenario(task) -> dict:
    ins = task.user_scenario.instructions
    def field(name):
        return getattr(ins, name, None) if not isinstance(ins, str) else None
    return {
        "id": task.id,
        "title": TITLES[task.id],
        "persona": task.user_scenario.persona,
        "reasonForCall": field("reason_for_call") or (ins if isinstance(ins, str) else ""),
        "knownInfo": field("known_info"),
        "unknownInfo": field("unknown_info"),
        "instructions": field("task_instructions"),
    }


class Session:
    def __init__(self, task):
        self.task = task
        self.lock = threading.Lock()
        self.env = new_env()
        st = task.initial_state
        self.env.set_state(
            initialization_data=st.initialization_data if st else None,
            initialization_actions=st.initialization_actions if st else None,
            message_history=[],
        )
        self.trajectory = []  # tau2 messages: what the evaluator replays
        self.log = []  # what the agent did, for its context in later turns

    def call(self, requestor: str, name: str, arguments: dict) -> dict:
        with self.lock:
            tc = ToolCall(id=f"call_{uuid.uuid4().hex[:12]}", name=name, arguments=arguments, requestor=requestor)
            msg = (AssistantMessage if requestor == "assistant" else UserMessage)(role=requestor, content=None, tool_calls=[tc])
            result = self.env.get_response(tc)
            self.trajectory += [msg, result]
            if requestor == "assistant":
                self.log.append({"name": name, "arguments": arguments, "result": result.content[:1500]})
            return {"content": result.content, "isError": bool(result.error)}

    def phone(self) -> dict:
        with self.lock:
            try:
                status = self.env.use_user_tool("check_status_bar")
            except Exception as e:  # noqa: BLE001
                status = f"Error: {e}"
            return {"status": self.env.to_json_str(status)}

    def score(self) -> dict:
        with self.lock:
            info = EnvironmentEvaluator.calculate_reward(
                environment_constructor=get_environment_manual_policy,
                task=self.task,
                full_trajectory=list(self.trajectory),
            )
        basis = [str(getattr(b, "value", b)) for b in (self.task.evaluation_criteria.reward_basis or [])]
        checks = [
            {
                "check": f"{c.env_assertion.func_name}({json.dumps(c.env_assertion.arguments)})",
                "met": bool(c.met),
            }
            for c in (info.env_assertions or [])
        ]
        expected = [
            {"requestor": str(getattr(a.requestor, "value", a.requestor)), "name": a.name, "arguments": a.arguments}
            for a in (self.task.evaluation_criteria.actions or [])
        ]
        return {
            "reward": info.reward,
            "basis": basis,
            "checks": checks,
            "expectedActions": expected,
            "note": "Scored on the final phone and account state (ENV_ASSERTION), as tau2 run scores it."
            + (" This task's ACTION check is not run here." if "ACTION" in basis else ""),
        }


SESSIONS: dict[str, Session] = {}
SESSIONS_LOCK = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    server_version = "tau2-bridge"

    def log_message(self, fmt, *args):  # quiet by default
        if os.environ.get("TAU2_BRIDGE_LOG"):
            sys.stderr.write("tau2-bridge: " + fmt % args + "\n")

    def send(self, code: int, body) -> None:
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def body(self) -> dict:
        n = int(self.headers.get("content-length") or 0)
        if n > 64 * 1024:
            raise ValueError("body too large")
        return json.loads(self.rfile.read(n) or b"{}") if n else {}

    def session(self, key: str):
        s = SESSIONS.get(key)
        if not s:
            self.send(404, {"error": "unknown session"})
        return s

    def do_GET(self):
        parts = self.path.strip("/").split("/")
        if self.path == "/healthz":
            return self.send(200, {"ok": True})
        if self.path == "/agent":
            return self.send(200, {"system": POLICY, "tools": AGENT_TOOLS})
        if self.path == "/scenarios":
            return self.send(200, {"scenarios": [scenario(t) for t in TASKS.values()]})
        if len(parts) == 2 and parts[0] == "sessions":
            s = self.session(parts[1])
            if s:
                self.send(200, {"scenario": scenario(s.task), "userTools": USER_TOOLS, **s.phone()})
            return
        if len(parts) == 3 and parts[0] == "sessions" and parts[2] == "log":
            s = self.session(parts[1])
            if s:
                self.send(200, {"log": s.log})
            return
        self.send(404, {"error": "not found"})

    def do_POST(self):
        parts = self.path.strip("/").split("/")
        try:
            body = self.body()
        except ValueError as e:
            return self.send(400, {"error": str(e)})
        if len(parts) < 2 or parts[0] != "sessions" or not SESSION_KEY.match(parts[1]):
            return self.send(404, {"error": "not found"})
        key = parts[1]
        if len(parts) == 2:
            task = TASKS.get(str(body.get("scenario", "")))
            if not task:
                return self.send(400, {"error": "unknown scenario"})
            with SESSIONS_LOCK:
                if key not in SESSIONS:
                    if len(SESSIONS) >= MAX_SESSIONS:
                        SESSIONS.pop(next(iter(SESSIONS)))
                    SESSIONS[key] = Session(task)
            return self.send(201, {"scenario": scenario(SESSIONS[key].task)})
        s = self.session(key)
        if not s:
            return
        action = parts[2] if len(parts) == 3 else ""
        if action in ("agent-tool", "user-tool"):
            name = str(body.get("name", ""))
            allowed = AGENT_TOOL_NAMES if action == "agent-tool" else USER_TOOL_NAMES
            if name not in allowed:
                return self.send(400, {"error": f"unknown tool {name}"})
            args = body.get("arguments") or {}
            if not isinstance(args, dict):
                return self.send(400, {"error": "arguments must be an object"})
            out = s.call("assistant" if action == "agent-tool" else "user", name, args)
            if action == "user-tool":
                out.update(s.phone())
            return self.send(200, out)
        if action == "score":
            return self.send(200, s.score())
        self.send(404, {"error": "not found"})


def main():
    port = int(os.environ.get("TAU2_BRIDGE_PORT", "8091"))
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"tau2 bridge on http://127.0.0.1:{port} ({len(TASKS)} telecom tasks)", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
