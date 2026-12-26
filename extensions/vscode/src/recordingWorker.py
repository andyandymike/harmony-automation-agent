"""Private pipe for one recording, run only with this extension's bundled core."""
import json
import os
from pathlib import Path
from queue import Empty, Queue
import sys
from threading import Thread
import time
from typing import NamedTuple
from uuid import uuid4

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "dist" / "runtime"))

from harmony_agent.core import Agent
from harmony_agent.errors import AgentError
from harmony_agent.observation import normalize_layout, resolve_target, selector_uses_refs
from harmony_agent.transport import HdcTransport

_PICK = object()
_TREE = {"max_nodes": 5000, "compact": False}


def recorded_layout(raw):
    """Read a historical native layout without touching live refs or the transport."""
    try:
        frame = normalize_layout(raw, "recorded-" + uuid4().hex)
        if not frame["quality"]["complete"] or not 0 < len(frame["nodes"]) <= _TREE["max_nodes"]:
            raise ValueError
        # Do not echo the duplicated facts/controls collections over the pipe.
        return {"observation": {key: frame[key] for key in ("frameId", "nodes", "quality")}}
    except (AgentError, RecursionError, ValueError, TypeError, OverflowError, AttributeError):
        raise AgentError("INVALID_LAYOUT", "Invalid recorded layout.", dispatched="no") from None


class _Choice(NamedTuple):
    frame: dict
    complete: bool
    selection: dict


class Recorder(Agent):
    """Choose on a new frame under the core's normal session/device locks."""

    on_acknowledged = None
    _combined_press = False

    def record(self, config, request, pick, on_acknowledged=None):
        command = request["command"]
        if command == "recordedLayout":
            return recorded_layout(request.get("layout"))
        params = {**_TREE, "session": config["session"], "device": config["device"]}
        if command == "start":
            return self.execute(command, params)
        if command not in ("press", "preparePress", "scroll", "fill"):
            raise AgentError("INVALID_ARGUMENT", "Unknown recording action.")
        self.pick = pick
        params["target"] = _PICK
        if command == "scroll":
            params["direction"] = request["direction"]
        if command == "fill":
            params["text"] = request["text"]
        self.on_acknowledged = on_acknowledged
        self._combined_press = command in ("press", "preparePress") and isinstance(self.transport, HdcTransport)
        try:
            return self.execute("observe" if command == "preparePress" else command, params)
        except AgentError as exc:
            if exc.code == "RECORDING_NO_PICK" and exc.dispatched == "no":
                return {"skipped": True}
            raise
        finally:
            self._combined_press = False
            self.pick = None
            self.on_acknowledged = None
            if command == "preparePress":
                self._last_capture = self._last_capture_time = None

    def _check_device(self, name, session):
        if self._combined_press:
            # The mandatory choice read verifies boot identity under these
            # same locks before the host can receive a candidate element.
            return self._check_connected(name, session)
        return super()._check_device(name, session)

    def _execute_locked(self, name, session, command, params):
        # The private observe runs under the usual device and session locks.
        # An unclaimed hover must not replace session refs or log a press.
        if command == "observe" and params.get("target") is _PICK:
            choice = self._read_choice(session)
            if choice is None:
                return {"skipped": True}
            self.store.require_device_owner(session)
            command = "press"
            params = {**params, "target": choice}
        return super()._execute_locked(name, session, command, params)

    def _press(self, device, node):
        super()._press(device, node)
        # Only a timing hint for the preview. The core must still complete
        # readback and preserve its original result if notification fails.
        if self.on_acknowledged:
            try:
                self.on_acknowledged()
            except Exception:
                pass

    def _read_choice(self, session):
        try:
            frame = self._capture(session, check_boot=self._combined_press)
        except AgentError as exc:
            if exc.code in ("INVALID_LAYOUT", "LAYOUT_INVALID", "LAYOUT_TOO_LARGE"):
                raise AgentError("RECORDING_NO_PICK", "No usable layout.") from exc
            raise
        observation = self._project(frame, _TREE)
        selection = self.pick(observation)
        if selection is not None:
            return _Choice(frame, observation["quality"].get("complete"), selection)

    def _fresh_target(self, session, target, *, refresh=False):
        if target is not _PICK and not isinstance(target, _Choice):
            return super()._fresh_target(session, target, refresh=refresh)
        # Both paths use exactly one selection from this locked request.
        choice = self._read_choice(session) if target is _PICK else target
        if choice is None:
            raise AgentError("RECORDING_NO_PICK", "No element selected.")
        frame, complete, selection = choice
        if (not complete or frame is not self._last_capture or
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
            if len(pending) > 5 * 1024 * 1024:  # 4 MiB native layout plus envelope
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

        def acknowledged():
            outbox.put_nowait({"type": "pressAck", "id": tag})

        if request.get("type") != "request":
            return
        try:
            result = agent.record(config, request, choose, acknowledged if request.get("notifyPress") else None)
        except AgentError as exc:
            # No screenshots, input text or private observations in error messages.
            send({"type": "error", "id": tag, "error": {"code": exc.code, "message": exc.message,
                                                         "dispatched": exc.dispatched}})
        else:
            send({"type": "result", "id": tag, "result": result})


if __name__ == "__main__":
    serve()
