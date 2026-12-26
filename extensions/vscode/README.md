# Harmony Agent for VS Code

[简体中文](README.zh-CN.md)

Operate a connected HarmonyOS phone, inspect the controls on its current screen, or replay a saved workflow from VS Code. Start a recording when you want to repeat a sequence.

Follow the [illustrated guide](https://github.com/andyandymike/harmony-automation-agent/blob/main/docs/guide/Harmony-Agent-en.html) to record a test, replay it and investigate a failure. On GitHub, select **Download raw file** and open the saved HTML in a browser. The offline guide covers 8 topics with 20 GIF walkthroughs and 25 screenshots. Play a demo next to the instructions, pause it or step through each action.

## Install

The `0.20.49` VSIX includes the Harmony Agent runtime. You can use the workbench without installing a separate CLI, wheel or pip package.

1. Install desktop VS Code 1.101 or later and Python 3.10+ on the computer that connects to your phone. For device access, install official HDC through the DevEco SDK or HarmonyOS Command Line Tools.
2. In VS Code, choose **Extensions → Install from VSIX…** and select `harmony-agent-workbench-0.20.49.vsix`.
3. Open a trusted workspace and click **Harmony Agent** in the Activity Bar. The workbench checks for installed tools. On a Mac, you can launch VS Code from Finder. Discovery checks common DevEco Studio, Homebrew and Python locations even when those tools are absent from PATH.

The workbench looks for your phone as it opens. Unlock the phone and approve debugging if prompted. Keep the workbench visible while waiting and it will check again automatically. Choose a device if several are connected. After a manual disconnect, select **Reconnect**.

When **Elements** opens, the first preview is read-only. Keep the phone on the same page until the workbench finishes matching the elements and you can select a control.

### Check or change detected paths

In the Command Palette, run **Harmony Agent: Detect and Configure Tools** to check the current paths or retry detection after installing a tool. You can also choose **Settings → Detect and configure tools** in the workbench.

| VS Code user setting | What the workbench looks for |
| --- | --- |
| `harmonyAgent.hdcPath` | The HDC executable in your environment or a known SDK location. |
| `harmonyAgent.cliPath` | An installed `harmony-agent` executable. This stays empty when the workbench uses the bundled runtime. |
| `harmonyAgent.mcpPythonPath` | The interpreter associated with the CLI, or a local Python 3.10+ interpreter for the bundled runtime. |

The workbench saves detected paths in user settings when it can. If settings are read-only, it can use the results in the current window. A selected project runtime takes priority. The workbench keeps paths you entered manually.

If the workbench cannot find HDC, choose **Detect and configure tools → Choose DevEco or SDK…**. Select the DevEco Studio app, SDK folder or HDC file. The workbench finds HDC inside that location. For other outdated manual paths, select **Open settings**, clear the value and rerun detection.

If the workbench finds a CLI inside your project's `.venv`, select it only if you trust it. The choice is remembered for this workspace only. Press Escape to skip it. When using a separate runtime, workflows combining gestures and control steps require `0.1.0a11` or later. Interactive debugging requires at least `0.1.0a10`.

The workbench follows the VS Code display language. Set `harmonyAgent.language` to `en` or `zh-CN` to override it.

### Build the VSIX from source

For a local build, clone the [project repository](https://github.com/andyandymike/harmony-automation-agent), install Node.js 22+ and run these commands from the repository root.

```sh
cd extensions/vscode
npm run package
code --install-extension ./harmony-agent-workbench-0.20.49.vsix
```

If the `code` command is unavailable, install the generated VSIX from the Extensions menu. For a separate CLI to run from your terminal, follow the [standalone installation guide](https://github.com/andyandymike/harmony-automation-agent/blob/main/docs/installation.md).

### Project runtime

A local project can provide `.harmony-agent/runtime.json` at its workspace root. Its initialization script can populate the four paths for the current machine. Relative paths resolve from the workspace folder that contains `.harmony-agent`. Set `cli` to a script that runs with `python <cli>`.

```json
{
  "version": 1,
  "python": ".venv/Scripts/python.exe",
  "cli": ".harmony-agent/launch.py",
  "src": "src",
  "hdc": "tools/hdc.exe"
}
```

The launch script can call `main()` from `harmony_agent.cli`. Use `.venv/bin/python` and the local HDC path on macOS or Linux. The chosen `src` goes first on the child process's `PYTHONPATH`.

Open the workbench in a trusted window and confirm the runtime. If more than one workspace folder supplies a file, pick the project first. The choice belongs to the current workspace. Use **Harmony Agent: Select Project Runtime** or the workbench settings menu to change it. A workspace without a project configuration uses VS Code settings and automatic tool detection. A selected file that becomes invalid or disappears reports an error. Use the same command to return to VS Code settings.

The selected runtime supplies the CLI, Copilot MCP, workflow debugger, device preview, network tools, pytest, and the copied Codex MCP configuration. Saving an updated configuration applies it after any active run or capture. Refresh devices after changing HDC. If you already pasted a Codex MCP configuration, copy it again to pick up changes.

## Open the workbench

Select **Harmony Agent** in the Activity Bar to open the editor workbench with Explorer showing the project tree. To keep another sidebar view in place, use **Harmony Agent** in the status bar or **Harmony Agent: Open Workbench** in the Command Palette. The Explorer toolbar phone icon also opens the workbench. The phone preview stays on the left as you switch between **Tests**, **Elements**, **Network**, and **AI exploration**. You can review a saved workflow or import a HAR offline. To use a phone, connect it by USB and allow HDC debugging. The workbench selects a single connected phone automatically. With several phones, choose one at the top.

| What you want to do | Where to go |
|---|---|
| Try something on the phone | Click, double-click, hold, swipe or use the wheel on the live preview. Hold before moving to drag. Use **Ctrl+wheel** or two touchscreen fingers to pinch. Above the preview, use **Back on phone**, **Home**, **Recent apps** or **Keyboard**. |
| Find and operate a control | Open **Elements**. Pick the control in the left screen or search by text or ID. Select a control to inspect its locator, tap it, or use text entry and scrolling where applicable. |
| Replay a saved workflow | In **Tests**, open a local workflow and review its steps. Return the phone to the starting screen, then choose **Replay on phone**. |
| See what happened last time | Open the run history, choose a run, then select a step for its evidence. Saved results are available with the phone disconnected. |

Checked workflows show the result of the check. Coordinate recordings show the phone's receipt for each gesture. A completed run with no final check records that its steps executed.

## Inspect elements, debug a workflow and inspect network activity

In **Elements**, use **Pick element** above the left screen to select a control in the snapshot. Its parents, properties and editable locator appear on the right. Refresh the snapshot to test the locator on a new frame. Use the pin beside a property to track changes. Select it again to unpin, with Undo available. You can add a tap to the workflow draft. To verify a result, choose **Insert a check** in a test case. Switch to **Live phone** to send touches from the preview.

Immediate actions use the selected control. Recorded actions use the unique locator match. If the two differ, check the names and switch to the match before operating it. Editing the locator or replacement text pauses automatic sampling. In a narrow window, picking a control collapses the preview. Use **Show screen** to pick another control.

In Elements, **Open app** and **Screenshot** are in the top-right **Settings** menu. Use **Disconnect** above the phone screen to release the workbench session and clear the live preview and the current control tree. **Reconnect** resumes the phone screen or refreshes the Elements snapshot in the current mode.

Open a control-based workflow and expand **Run settings & debugging → Breakpoints & step debugging**. While paused you can probe a locator, step into the next operation, continue, or stop. The runner retains variables, branches and loop state. Choose **Export run evidence** from a step's evidence tools or **Export exploration evidence** from an exploration report to save offline HTML. The **Harmony Agent: Open Exported Evidence** command opens it in VS Code.

Open the **Network** tab. Use **Requests** to record native HTTP from a debug app, connect ArkWeb or import a HAR. Filter by method, host or status, search retained headers and bodies, compare exchanges, or edit and resend a request through the local test gateway. In **Mock & rewrite**, organize rewrite rules and response sequences into rule groups. Preview a rule against captured requests, then inspect its effect on new gateway traffic.

In a rule or response sequence editor, **Esc** keeps your draft and **Ctrl+S** (**⌘S** on macOS) saves it. **Cancel** offers an immediate undo. Resending a request requires separate confirmation. [Network guide](NETWORK.md)

## Explore an app

Open the **AI exploration** tab or run **Harmony Agent: Explore App** from the Command Palette. Open the app on the selected phone and choose a mode.

- **Explore the current screen** accepts an optional focus such as “try Settings and Help first.” The assistant chooses among observed controls. The workbench records pages, states, attempted entries and return paths. The initial budget is 20 device inputs or three minutes and can be changed before starting.
- **Explore a case’s other paths**. In AI Exploration, choose a case and a starting point, either the start of the case or immediately after a step. You can also right-click a step in Tests. You can choose the case and position offline. Once started, the script runs through that position, then AI reads the controls on the resulting screen and tries up to two alternative routes. The position list explains any replay limits.

Pause to take over the phone. To continue, select the same device and restore the expected screen. Closing the workbench pauses an exploration. In **AI Exploration**, expand **Exploration history** to open saved reports offline. **Coverage** shows the entries tried or skipped in each observed state. **Findings** distinguishes failed checks, observations needing review and blocked tests. Open **Action trace** for recorded before/after controls. When a failing route has stable selectors and an explicit expectation, choose **⋯ → Save regression workflow** and replay it from the same starting state. Reports and run evidence stay on the computer. Your model provider receives the controls and candidates used for the current decision.

The case exploration report shows whether the script reached the starting point and which alternatives were tried. Choose **Preview as a new case** on a recorded branch to review the retained steps and the action taken. Give it a name and save it as a separate case. The new case contains only the path that actually ran. You can add a note to an observation, ignore it, or reopen it. For eligible failed checks, return the original device to its starting page and run an independent recheck.

## Record by hand

Above the phone preview, choose **Auto** or **Preview only**, then select **Start recording**. Auto uses the first screen you touch until you finish. After two consecutive automatic recordings in the preview, the next session defaults to **Preview only** for a faster start. To record touches on the phone, choose **Auto** again. Your manual choice is remembered locally.

In **Elements** mode, hover over the target in the preview. Green outlines an identified element. Amber indicates multiple matches and gray means no match yet. Hovering never operates the phone. On supported devices HiDumper can show a dashed blue **Possible target** or warn when the dialog or target moves. The recorder still checks the full control tree before sending a tap. Turn hints off with `harmonyAgent.recordingInspectorHints`.

A tap immediately appears as a temporary step. When **Tap a new target** appears on the new page, click a different control once. A second row marks the pending tap. No need to click again. The recorder waits for the first step to succeed and the screen to stabilize, then checks the new element. If the screen changes or the element cannot be verified, that tap is dropped even if you allowed automatic positions. Check the refreshed preview before continuing. For other gestures, wait for **Recorded · Ready**.

In **Tests**, browse earlier groups of 40 steps or return to the latest step. Finish recording to see the full list.

Each recording starts in **Elements** mode. Switch to **Coordinates** above the preview before recording or while recording. Switching affects future steps only.

**In the preview**, an unmatched tap waits for your decision before it reaches the phone. Choose **Use position** or press Esc to cancel. Check the option to allow positions for the rest of this recording. The recorder still looks for an element first. Choose **Ask again** to restore prompts sooner. Each new recording starts with prompts enabled. Raw text and Home still require separate confirmation.

The top bar shows the current task and elapsed time. Select **Stop searching** to pause device discovery. Refresh the device list to restart it. Countdown timers show when the next device or preview retry is due. A timed network capture still needs its final response from the phone after the timer reaches zero.

**On the phone**, wait for a step to appear before tapping again. With the bundled runtime and native layout support, the recorder checks the previous screen for the target and the next screen for its effect. For example, a checkbox should change state and a dismissed picker should show the new value in its field. Fast taps may return only the final state. Unmatched touches have already happened. They stay in order as **Pending** while you continue. Review them when you finish or choose **Allow positions for pending and later unmatched touches**. If a preview action has an uncertain result, check the phone and confirm what happened. Neither answer sends the action again.

**Pause and resume**. Select **Pause** and wait for **Recording paused** before adjusting the phone. Changes made during the pause stay out of the case. After selecting **Resume**, wait for a fresh screen and recording to restart. If an action needs confirmation, check the prompt before tapping again.

**When you finish** recording on the phone, the draft opens immediately. Browse steps and enter a name while the recorder receives late touches and checks the final screen. Select **Save after verification** and choose a local folder to save automatically once checks pass. Use **Cancel automatic save** to withdraw the request. Pending or unsupported actions and incomplete recordings require manual review and saving. Avoid new taps during this time. When switching from Auto to the preview, a late phone touch ends the recording and cancels the queued preview input. Check the last few steps against the phone if a warning appears. The recorder never repeats a missing touch automatically.

Native recording layouts can contain screen text. The extension removes its temporary layout files from the phone after reading them. An unexpected disconnection can leave files behind. Saved plans may contain text locators but omit the raw layouts. Turn off `harmonyAgent.recordingPhoneLayouts` before recording sensitive screens. If disabled or unavailable, review unmatched phone touches by position or choose **Preview only** for element recording.

**After recording**, the recorder can recover a unique element for an approved preview tap using the original page. Manual coordinates stay unchanged. Choose **Check step N** to review the tap, pick a control from the recorded image or list, keep the position or skip a pending touch. You can undo the latest change. Approved positions can be saved directly. Resolve pending phone touches before saving. Review and save do not operate the phone. Replay to verify the result.

Recent review images stay in draft memory and are excluded from saved cases. Turn off `harmonyAgent.recordingSnapshots` before recording sensitive screens. When no reliable image is available, use the available control list or the position and skip options.

**Continue from a failure** when the latest simple case run stopped at an unsent press, fill or scroll because of a locator error. Stay on that screen, select **Choose a replacement control**, check the control and remaining step count, then select **Continue from step N**. The partial run preserves the original failure and file. Review and save the changes, then run the whole case to verify it. Coordinate-only recordings, composed cases, rule groups and pytest runs are excluded.

UiTest can provide touch-time control information from API 20. A workflow with both kinds of steps requires runtime `0.1.0a11` or later.

When a row and its label share an ID, the recorder can distinguish them by type. For a button without an ID, it can use a unique text label inside the button. Replay these steps in the same app language. If a match is ambiguous, choose coordinates for that step or cancel.

In a recognized single-choice dialog, tap the radio, caption or row to record the option by name. Independent buttons remain separate. In **Elements**, you can select a caption and add a press step for the enclosing control while keeping the caption selected for inspection.

To send text, first focus the input field in the phone preview, then type or paste into **Keyboard** and send it. **Recent apps** uses the phone's gesture navigation. Pinch requires a device with multi-finger touch injection.

Select **Finish recording** and review the steps. For screen coordinates, remove any unsupported gestures and replay with the same screen size, orientation and layout. Keep or edit the suggested name. Choose **Save case** or press Enter in the name field, then choose the parent folder. Cancelling the folder picker keeps the recording. Use **⋯** to edit the case, save as JSON or discard the recording.

## Work with test cases

Open **Tests** to find cases saved from a recording or AI exploration. **Open file** accepts both saved cases and workflow JSON. Select a case name or an editable Given, When or Then row to edit it in place. When a run matches the current workflow, step statuses appear beside those same steps. Select a status to view its evidence. Expand **Case history** to inspect a past run.

Select **Save case** while reviewing a recording, or select a reproducible route or finding in an exploration report. Review the actions and expected result before saving. Share the entire new case directory to keep the steps and their origin together. A recording with no final assertion can be saved for replay. Coordinate gestures replay using the recorded device layout.

Select **New case** to start with an empty step list. Under **Insert step**, choose **Insert an action** or **Insert a check**. You can add either at the beginning, middle or end without configuring AI. Choose **Cancel** or press **Esc** to close the current form. If there are unsaved changes, **Exit editor** lets you save, discard or continue editing. You can choose a phone while editing. Switching phones clears live control suggestions and keeps the draft.

**Organize with AI** uses the case goal, existing checks and recorded page context to suggest names, groups and BDD roles. Review the suggestions before saving. A case with pending descriptions is saved as a draft. A case with executable actions can run in the workbench. The pytest settings show any missing starting or final checks.

In lists with batch actions, click **Select multiple** or hold the left mouse button on a row. Checking an item displays its details. Unchecking the item on display returns to the last one still checked. Ctrl-click (Cmd-click on macOS) toggles an item and Shift-click selects a range. **Select all** covers the current list or filter results. **Clear selection** keeps selection mode open. Switching tabs, changing filters or starting another task exits selection mode.

The selection toolbar and the context menu on a selected step offer **Save section**, **New case from selected steps**, and **Delete selected**. Selecting all in a case includes its starting conditions and final assertions. A section saves the selected steps from one sequence in workflow order. Deletions stay in the case draft and **Undo deletion** restores the whole selection.

Double-click a step or choose **Edit step** to change its name, BDD role, description and group. Expand **Execution settings** to change its action or checks. To choose a locator, open the relevant phone page and select **Pick on screen**. Click the highlighted control, or right-click to choose among overlapping controls. **Read current page** opens the searchable control list. Choose **Save case** or press **Ctrl+S / ⌘S**. To edit more steps first, choose **Apply to draft** (**Ctrl+Enter / ⌘Enter**). Right-click a row or choose **⋯** to see the step name and its editing, duplication and reuse commands. Right-click between two steps or at the end of the list to add steps at that position or start a new case there. Click the divider to open the insertion options.

When a new case has the same name as an existing folder, it is saved in a separate folder with a numeric suffix. Removing a case from the library keeps its files on disk.

Choose **Workbench** or **pytest** in the runner selector, then select **Run**. In the failure report, expand **Original failure evidence** to see the saved page and related requests. **Analyze failure with AI** can suggest a locator, a wait, or a navigation step. For a locator failure with insufficient evidence, bring the phone to the relevant screen and choose **Use current phone screen to analyze**. **Try repair** shows progress and **Trial details** in the original report. The trial starts at the beginning of the case and checks the step that failed. Once that step passes, select **Apply to case** to save the change. Use **Run current case** to check the whole case. For a missing test upstream, try the address in the report and select **Save test upstream** after the request reaches it. Expand **Repair change** to open the case editor when you want to adjust a proposed workflow change yourself.

### Reuse a case or extend it with exploration

Point between steps and click the insertion line. You can also right-click a step to choose its insertion side. At the beginning, between steps, or at the end, choose **Write a step description** or **Reference a case**. Descriptions can be saved as a draft alongside existing steps and references. Choose **Generate steps** on a pending row to open AI Exploration at that position. Replay the preceding executable steps or bring the phone to the starting page. Review the proposed actions and assertions, then apply them to the row. The original description remains visible and its executable steps can be expanded. Generate all pending steps before running the case or exporting it to pytest.

Find a reference source by name, step or tag. Expand **Preview steps** to inspect it before inserting the reference. To reuse a sequence, choose **Save a reusable section** on any step in that sequence. Select the **First step** and **Last step** and review the included steps before saving. When a coordinate recording gains control actions or checks, the combined workflow preserves the recorded coordinates and delays and runs in one device session.

For an AI-assisted change, right-click the step and choose **Revise with AI**. Enter your feedback and review the proposed actions and checks at that position before applying them.

Use **Case feedback** for changes that span the workflow. Add all step feedback and insertion descriptions to the draft, then choose **Explore the whole draft**. Exploration follows the updated order in one phone session. Review the combined changes and choose **Verify the full replay** from the case’s starting state. Save the verified plan with **Save as a replayable version**. For a pending change inside a branch or loop, first generate its steps from the phone page where it runs.

A reference runs its saved steps at the insertion point. **References** can filter updates and missing sources, and **Where used** lists saved callers. Case identity follows the source metadata when a case is renamed or moved. Use **Review update** to inspect differences, verify a copy, and adopt a new version. If a source is unavailable, its saved steps can still run. You can locate the same case, replace the reference, or convert it to local steps.

To extend the current case, choose **Add steps to this case with AI** at the insertion point. Describe what to do or verify, then choose **Replay and explore**. The workbench replays the script up to that point and follows your goal on the device. Review the new steps and insert them into the draft. Any original steps after that position follow the insertion. Run the case when you want to check that the rest still passes.

To start a separate draft, choose **New case from here → Copy the steps up to here**. You can rename the new case, edit the copied steps, and add its own actions and assertions. To copy individual steps, select the top-level rows you want, including any starting conditions and final checks, then choose **New case from selected steps**. They keep their original order. To include a condition, loop, description, or reference with its contents, select the whole row. Choose **Explore other paths** when you want the device to try alternative routes from a checkpoint.

Save both `workflow.json` and its `.harmony-case.json` metadata with the project. Workbench replays coordinate cases and runs control cases. Standalone pytest runs the expanded `workflow.json` for control cases with a generated test. Edit composed cases in Workbench to preserve their reference layout.

## Add a recording to pytest

After recording by control, open **Add checks (optional)**, set the checks and choose **Save case**. The generated pytest runner requires a starting condition and a final assertion. You can also choose **Generate pytest case** from an existing workflow. Choose a project folder and a new case name. Commit the editable `workflow.json` alongside its `test_*.py`. Coordinate gesture cases replay in the workbench.

Run the following PowerShell commands from the case folder. Collection works offline. Execution needs pytest in your chosen Python environment, a Harmony Agent CLI executable, and the named device connected and at the expected starting screen.

```powershell
python -m pytest --collect-only -q .
$env:HARMONY_DEVICE = "your-device-id"
$env:HARMONY_ARTIFACT_DIR = "$PWD/artifacts"
python -m pytest -v . --junitxml=results.xml
```

Choose **Run test case** on a pytest case to run it against the selected device. Install `pytest` separately in the interpreter used for the test. With a project runtime selected, use its interpreter. In VS Code settings mode, the workbench uses the active VS Code Python interpreter, falling back to the bundled runtime's interpreter or `python`. Set `HARMONY_PYTEST_PYTHON` to select an interpreter explicitly in that mode. `HARMONY_AGENT_CLI` and `HARMONY_HDC` accept executable paths. Each run gets its own evidence folder. CLI state is stored there by default. Set `HARMONY_STATE_DIR` to use another location.

The report opens in the workbench and can be reopened from the run history. **Test phases** shows collection errors, setup, test execution and teardown, with failure details. The step timeline shows executed controls and assertions with the available saved pages for both passing and failing runs. A teardown failure marks the case failed even when all device assertions passed. Existing cases generated by 0.16.0 are supported.

In **Tests**, insert **Enable rule group** and **Turn off rule group** steps at the positions where the gateway should switch during a workbench run. The enable step saves the selected snapshot in `workflow.json`. For pytest cases with a rule group configured for the entire run, configure the project's rule group fixture. Set `HARMONY_RULE_GROUP_FIXTURE` to a fixture **registered by your project**. The fixture returns a function accepting the keyword arguments `rule_group`, `device` and `state_dir`. That function returns a context manager that prepares the rules and device route on entry and cleans up on exit. Here, the consuming project supplies `project_gateway` and its `route` context manager.

```python
# conftest.py
import pytest

@pytest.fixture
def harmony_route(project_gateway):
    def prepare(*, rule_group, device, state_dir):
        return project_gateway.route(device=device, rules=rule_group, state_dir=state_dir)
    return prepare
```

Use `$env:HARMONY_RULE_GROUP_FIXTURE = "harmony_route"` in the terminal, or enter the fixture name when the workbench asks. A missing fixture fails before device operations.

## Offline work and drafts

In **Tests**, open a local workflow or select a case to view its saved evidence. **Case history** opens earlier reports, and **All runs** lists runs across different cases. Reconnect the intended phone to replay.

The task bar shows ongoing work across tabs. You can stop a run there, including pytest started from this workbench. Stopping cannot undo an input already sent. Check the phone before repeating any step marked unknown. After disconnecting, reconnect before running a case, operating the phone or starting a device capture. Saved reports, editing and HAR import remain available offline.

Hiding the workbench suspends its screen preview. Closing the workbench ends an active recording and requests cancellation of replay and AI work. Reopen the workbench in the same VS Code window to review a recording or earlier assistant tasks for the selected phone. Save workflows to disk before reloading or quitting VS Code.

## Using the AI assistant

In **AI exploration**, expand the AI assistant to enter a goal or ask it to read the current screen. You can follow progress and stop a task while it runs. If it produces reusable control-based steps, review and save them from its result. The assistant can also suggest a check after recording or explain a step in a run. Manual operation, inspection, recording and replay work without a model provider.

## AI provider

Open the workbench’s **Settings** menu and choose **AI provider settings**. The VS Code User setting `harmonyAgent.aiProvider` applies to exploration, phone tasks, recording check suggestions and step explanations.

- **GitHub Copilot** is the default provider for AI commands. Sign in with your Copilot account. If VS Code prompts for model access, allow Harmony Agent to use the model.
- **Codex** requires the local Codex CLI 0.146.0 or later. Run `codex login` if needed, select `codex` in the setting, and set `harmonyAgent.codexPath` if the executable is outside PATH.

With Copilot selected, open **AI exploration** and click **Copilot · Select model**, or choose **Settings → Select Copilot model**. You can also run **Harmony Agent: Select Copilot Model** from the Command Palette. Search by name or ID and select a model. The picker sets the model for the workbench's built-in tasks. External Copilot Chat has its own selection.

If you haven't chosen a model, the first task uses the only available model or asks you to choose from the list. Your choice is saved as `harmonyAgent.copilotModel` on this computer. If settings are read-only, the choice lasts for the current window. If your chosen model becomes unavailable, reopen the picker to choose another one. The workbench shows the model name during the task.

The selected provider receives the goal and relevant page controls or run evidence when you request AI assistance.

## Optional external AI chat and MCP

For a separate conversation in Copilot Chat or the Codex desktop app, run **Harmony Agent: Continue in External AI Chat** from the Command Palette. Choose a provider and review the draft in that chat before sending it.

- **Copilot Chat.** Run **MCP: List Servers**, start **Harmony Agent**, and enable its tools in Chat agent mode. The optional `skills/harmony-agent` folder in the project repository can be copied to the app project's `.github/skills/harmony-agent` directory for device and workflow instructions. [MCP in VS Code](https://code.visualstudio.com/docs/copilot/customization/mcp-servers)
- **Codex desktop.** In the external chat menu, choose **Copy Codex MCP configuration**. Add the generated `[mcp_servers.harmony]` entry to the trusted project's `.codex/config.toml`, then open a new chat there. To send future drafts to that project, set `harmonyAgent.codexProjectPath`. To share saved run evidence across windows, point `harmonyAgent.stateDir` to the same evidence directory. [Codex MCP](https://developers.openai.com/codex/mcp/)

## Develop

Open `extensions/vscode` in desktop VS Code. To test the bundled runtime from a source checkout, run `node scripts/stageRuntime.js` in that folder before pressing F5 to launch the Extension Development Host. Run `npm test` with Node.js 22+ for the offline suite. Install `pytest` in the test interpreter to include the generated case and report tests. Set `HARMONY_TEST_PYTHON` if the interpreter is outside PATH.

Project code is distributed under [MIT](LICENSE). The bundled button and text-field styles retain their [upstream MIT notice](media/ui/vendor/elements-lite/LICENSE).

For new workbench views, use `actionButton` from `media/ui` for standard actions, `vscode-textfield` for single-line text fields, and `tabList` with `tabPanels` for tabs. The extension ships the base control styles and keeps theme overrides in `media/ui/components.css`. Network shows the distinction between segmented workspace navigation and the tabs for a single request. Check opening, acting and returning by keyboard in a narrow editor when changing either pattern.
