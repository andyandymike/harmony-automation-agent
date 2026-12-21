# Installation

Choose the [VS Code workbench](../extensions/vscode/README.md) or a standalone CLI. Both support manual testing without an AI assistant.

## Prerequisites

| Requirement | Setup |
| --- | --- |
| Python 3.10+ | Install Python on the same computer as HDC. A virtual environment is recommended for a standalone CLI. |
| Official HDC tools | Install through DevEco or HarmonyOS Command Line Tools. |
| HarmonyOS device or emulator | Unlock it, enable debugging and authorize the execution host. Device-side UiTest must be available. |
| Target app | Install it separately; opening an app requires its bundle and launch Ability. |
| Input method, for text entry | Complete first-run setup. Verified `fill` needs a supported editable control with a stable ID unique within its app window. |

For the standalone CLI, put HDC on PATH, set `HARMONY_HDC` to its executable path, set `HDC_HOME` to its containing directory, or pass `--hdc PATH`. Python and HDC must run where the device is accessible. A remote workspace or container does not automatically inherit another host's USB connection.

The installed runtime has no third-party Python dependencies. Node, Hvigor, the app SDK and signing tools are needed only when building/signing an app, such as the optional [fixture](fixture.md). They are not needed to operate an already installed app. See [compatibility](compatibility.md) for tested environments and troubleshooting.

## Install the VS Code workbench

In desktop VS Code 1.101 or later, select **Extensions → Install from VSIX…** and choose `harmony-agent-workbench-0.20.38.vsix`. Open a trusted workspace and select **Harmony Agent** in the Activity Bar. For device access, install local Python 3.10+ and official HDC from the DevEco SDK or HarmonyOS Command Line Tools.

The workbench detects local tools, including common macOS installations outside your terminal's PATH. It fills available paths in user settings while keeping manual paths and your selected project runtime. If no external CLI is configured or found, the VSIX can run its bundled code with local Python. In this mode `harmonyAgent.cliPath` stays empty and you can skip the pip and wheel instructions below.

Use **Harmony Agent: Detect and Configure Tools** in the Command Palette to check the selected paths after installing or moving tools. If settings are read-only, the workbench can still use detected paths in the current window. See the [workbench guide](../extensions/vscode/README.md) for workspace environments and manual overrides.

## Install the standalone CLI from source

```sh
git clone https://github.com/andyandymike/harmony-automation-agent.git
cd harmony-automation-agent
python -m venv .venv
```

Windows:

```powershell
.venv/Scripts/python.exe -m pip install .
.venv/Scripts/harmony-agent.exe --version --json
```

POSIX hosts:

```sh
.venv/bin/python -m pip install .
.venv/bin/harmony-agent --version --json
```

Building from source may need setuptools. The examples below use `harmony-agent` for the installed executable. For source-only use, set `PYTHONPATH=src` and invoke `python -m harmony_agent` instead.

## Install an offline wheel

This development alpha has not been published to PyPI. If you have a wheel built from the selected source version, install that exact artifact. For example, on Windows:

```powershell
python -m venv .venv
.venv/Scripts/python.exe -m pip install --no-index --no-deps ./harmony_automation_agent-0.1.0a11-py3-none-any.whl
.venv/Scripts/harmony-agent.exe --version --json
```

On POSIX hosts, substitute `.venv/bin/python` and `.venv/bin/harmony-agent`. Check the filename, reported version and matching documentation; do not substitute an older wheel when evaluating current source.

The wheel includes the standalone Python CLI and MCP adapter. Install the Skill and device tools separately as needed.

## Verify the standalone CLI

Check version and schema without a device:

```sh
harmony-agent --version --json
harmony-agent schema execute --json
```

These are installation checks, not steps to repeat before every task. Then select an exact device and read its current page:

```sh
harmony-agent devices --json
harmony-agent start --device YOUR_DEVICE_ID --session demo --json
harmony-agent detach --session demo --json
```

Check `data.observationReady`, app identity and usable controls in the returned observation. An empty device list means device operation is not ready. If setup fails, use `doctor --device YOUR_DEVICE_ID --json` and inspect `data.ready` and the individual checks. For a repeatable action with readback, follow the [README example](../README.md#act-and-verify) after installing the fixture.

For an already known complete workflow, `execute` can validate initial conditions, run, verify final goals and detach in one call; it does not require a preliminary `start`. Save a raw plan once and reuse `execute --device DEVICE --session TASK --plan-file FILE` for new authorized tasks with the same contract. See [workflow setup and recovery](../skills/harmony-agent/references/workflows.md). `execute` defaults to decision output; exploratory `run` keeps its compatible full default. A retained or failed cleanup needs separate attention, not a repeated workflow.

Attaching and detaching do not start, stop or reset the device. SDK authorization and input-method initialization remain separate setup steps; there is no all-in-one environment installer.

## Optional agent setup

Choose CLI, Skill or local stdio MCP using [agent integrations](integrations.md). Install the entire Skill directory, including its references and license, using [Skill setup](skill-setup.md).

First check offline version/schema invocation from the host. Then perform a small reversible task with an observable result. Verify Skill discovery, MCP tool access and any optional delegation in the actual host; successful package installation alone does not test these integrations.

## Upgrade and uninstall

Retain needed reports and detach active sessions before switching versions. Install the selected replacement wheel, check its version/schema, and establish fresh device evidence through `start` or a known `execute` workflow's initial conditions. Do not reuse old frame refs. Older versions may not read newer state formats; see [version handling](compatibility.md#protocol-and-version-handling).

To uninstall on Windows:

```powershell
.venv/Scripts/python.exe -m pip uninstall harmony-automation-agent
```

On POSIX hosts:

```sh
.venv/bin/python -m pip uninstall harmony-automation-agent
```

Uninstalling the Python package leaves HDC, the SDK, apps, separately installed Skills and existing `.harmony-agent/` state in place.

## Local evidence

Keep raw trees, screenshots, request files and execution records in `.harmony-agent/` or another explicitly excluded local directory. Review summaries before sharing them. Use synthetic reproductions in public issues and tests; see [CONTRIBUTING](../CONTRIBUTING.md).
