"""Private pipe for one recording, run only with this extension's bundled core."""
import json
import os
from pathlib import Path
from queue import Empty, Queue
import sys
from threading import Thread
import time

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "dist" / "runtime"))

from harmony_agent.core import Agent
from harmony_agent.errors import AgentError
from harmony_agent.observation import resolve_target, selector_uses_refs

_PICK = object()
_TREE = {"max_nodes": 5000, "compact": False}


class Recorder(Agent):
    """Choose on a new frame under the core's normal session/device locks."""

    def record(self, config, request, pick):
        command = request["command"]
        params = {**_TREE, "session": config["session"], "device": config["device"]}
        if command == "start":
            return self.execute(command, params)
        if command not in ("press", "scroll", "fill"):
            raise AgentError("INVALID_ARGUMENT", "Unknown recording action.")
        self.pick = pick
        params["target"] = _PICK
        if command == "scroll":
            params["direction"] = request["direction"]
        if command == "fill":
            params["text"] = request["text"]
        try:
            return self.execute(command, params)
        except AgentError as exc:
            if exc.code == "RECORDING_NO_PICK" and exc.dispatched == "no":
                return {"skipped": True}
            raise
        finally:
            self.pick = None

    def _fresh_target(self, session, target, *, refresh=False):
        if target is not _PICK:
            return super()._fresh_target(session, target, refresh=refresh)
        # Do not reuse a frame from the last gesture or a previous CLI call.
        try:
            frame = self._capture(session)
        except AgentError as exc:
            if exc.code in ("INVALID_LAYOUT", "LAYOUT_INVALID", "LAYOUT_TOO_LARGE"):
                raise AgentError("RECORDING_NO_PICK", "No usable layout.") from exc
            raise
        observation = self._project(frame, _TREE)
        selection = self.pick(observation)
        if selection is None:
            raise AgentError("RECORDING_NO_PICK", "No element selected.")
        if (not observation["quality"].get("complete") or
                selection.get("frameId") != frame["frameId"] or
                selector_uses_refs(selection["locator"])):
            raise AgentError("STALE_REF", "Invalid recording frame or selector.")
        # Resolve the saved locator independently of its transient ref.
        node = resolve_target(frame, selection["locator"])
        if node["ref"] != selection["ref"]:
            raise AgentError("STALE_REF", "The selected control does not match its locator.")
        self._require_actionable(node, frame)
        if time.perf_counter() - self._last_capture_time > 1.0:
            raise AgentError("STALE_REF", "The selected recording frame expired.")
        return node, frame


def send_lines(messages):
    while event := messages.get():
        data = json.dumps(event, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n"
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()


def receive_lines(messages):
    # A stalled extension host must never hold the device lock indefinitely.
    pending = bytearray()
    try:
        while chunk := os.read(0, 65536):
            pending.extend(chunk)
            if len(pending) > 1024 * 1024:
                return
            while b"\n" in pending:
                line, _, pending = pending.partition(b"\n")
                messages.put(json.loads(line))
    finally:
        messages.put(None)


def serve():
    inbox = Queue(maxsize=4)
    outbox = Queue(maxsize=4)
    send = outbox.put
    Thread(target=receive_lines, args=(inbox,), daemon=True).start()
    Thread(target=send_lines, args=(outbox,), daemon=True).start()
    config = inbox.get()
    if not config:
        return
    agent = Recorder(config["stateDir"], config.get("hdcPath"))
    send({"type": "ready"})
    while request := inbox.get():
        tag = request["id"]

        def choose(observation):
            # A full tree can exceed the OS pipe buffer. Bound the write as
            # well as the response wait while the session/device locks are held.
            send({"type": "choose", "id": tag, "observation": observation})
            try:
                answer = inbox.get(timeout=2)
            except Empty:
                raise AgentError("STALE_REF", "The preview did not respond in time.") from None
            if not answer or answer.get("type") != "choice" or answer.get("id") != tag:
                raise AgentError("STALE_REF", "Recording interrupted.")
            return answer.get("selection")

        if request.get("type") != "request":
            return
        try:
            result = agent.record(config, request, choose)
        except AgentError as exc:
            # No screenshots, input text or private observations in error messages.
            send({"type": "error", "id": tag, "error": {"code": exc.code, "message": exc.message,
                                                         "dispatched": exc.dispatched}})
        else:
            send({"type": "result", "id": tag, "result": result})


if __name__ == "__main__":
    serve()
