# Harmony Agent for VS Code changelog

## 0.20.52

- Pause and resume a recording. Wait for the pause confirmation before adjusting the phone. Resuming reads a fresh screen. Preview taps give immediate feedback, and pending decisions have their own labels.
- Name a case and choose its local folder while the last touches arrive. **Save after verification** is optional and can be cancelled. Incomplete or unresolved steps keep the draft open.
- Show elapsed time, retry countdowns, progress and next actions across connection, case authoring, recording, replay, debugging, exploration, AI and network capture. Stop a device search without accepting late results.
- Read up to eight case entries in parallel and leave a full idle interval after each element sample. Suspend timers on hidden pages.

## 0.20.51

- Open the draft as soon as phone recording stops. Show late steps as they arrive and keep the list browsable during final verification. Enable edits and saving once the recording is ready for review.
- Measure elapsed time while waiting for delayed phone actions. Continue reading after new data arrives and flag incomplete rows at the deadline.

## 0.20.50

- Read per-touch layouts from the phone recorder with the bundled runtime. Avoid concurrent UiTest reads, wait for late touches at stop and cancel a conflicting preview tap during automatic source selection.
- Verify checkbox and picker changes against consecutive layouts. Preserve uncertain touches for review in their original order, flag consecutive unclear results and warn when the final screen disagrees with the recording.
- Show optional HiDumper hover hints while the full preview tree is being checked. Add settings for native recording layouts and Inspector hints.

## 0.20.49

- Accept a single provisional tap as soon as a new preview page appears. Show it separately while the previous step finishes. Verify the stable image and the element before sending it, with no automatic coordinate fallback.
- Read the device boot identifier and the complete control tree together on bundled element taps. Keep device enumeration, full post-action observation and restart checks.

## 0.20.48

- Show a provisional row for each preview gesture and remember the recording source locally. After two automatic preview sessions, default to Preview only until the user selects Auto.
- Start element lookup during tap detection and use stable post-tap frames captured during readback. Recheck the element on the phone before sending a tap.
- Put the latest recorded step and action log above the collapsible phone controls.
- Show when a gesture is being processed and when the preview is ready again. Wait for a fresh image after recording a step, even if the screen looks the same.
- Highlight elements under the pointer and begin a read-only lookup on hover in preview recording.
- Ignore repeated taps while a step is pending. On a stable new page, accept one tap on a different target and verify it after the previous step succeeds. Preserve deliberate double taps and validate the same element across incidental screen updates.

## 0.20.46

- Start device discovery while the workbench opens. Use HDC directly with the bundled runtime when possible and keep custom CLIs and project runtimes in control of their own devices.
- Reuse verified Python installations across launches. Device discovery can begin while detected paths are being saved.
- Show progress as tools, devices, the preview and elements load. In Elements, show a read-only preview first, then enable selection on a fresh image captured after reading the controls.
- Retry device discovery while the workbench is visible and waiting for a phone. Respect a manual disconnect, an active recording and the device picker when several phones are connected.

## 0.20.45

- Keep recording in Elements mode. Approve a missed preview tap inline, cancel it, or allow positions for the rest of this recording. Unmatched physical touches stay in order for review without replaying them.
- Review uncertain steps on the original screen when available. Choose another control, keep the position, skip a pending touch or undo the last change. The recorder can recover a verified element from an approved preview tap. Manually chosen coordinates stay unchanged.
- Keep recent review images in draft memory only. Turn off `harmonyAgent.recordingSnapshots` before recording sensitive screens.
- Pause when a phone action has an uncertain result. Confirm what happened on the phone without sending the action again.
- For eligible locator failures in a simple case, reselect the control and run just the remaining steps. This separate run preserves the failed report and leaves the original file unchanged.

## 0.20.44

- Offer a verified option only once when reselecting a case step or adding a press from Elements, even when the radio has its own accessibility ID.

## 0.20.43

- Record a single-choice dialog option by clicking its radio, caption or row in the preview. When the group can be verified, all three use the same unique option text for playback, element actions and case editing.
- Keep unrelated buttons separate and ask before falling back to coordinates when an option cannot be verified.

## 0.20.42

- Select **Preview only** before recording to skip phone touch monitoring. **Auto** still accepts the first interaction on either screen.
- Reuse the bundled Python process during recording. Select and verify preview controls on one fresh tree and keep the post-action check.
- Improve rapid phone tap matching for stable controls. Explain when a tree is still loading, failed to load or has no matching control.
- Avoid resending unchanged preview images and show long recordings in groups of 40 steps. Finish recording to see the full list.

## 0.20.41

- Choose **Use coordinates and don't ask again** to keep recording unmatched gestures without repeated prompts. Both the preview and phone recorder still try elements first.
- Restore prompts above the preview at any time. The choice resets for each new recording.

## 0.20.40

- Pick an option by its unique label in a modal list. Covered page controls and a separate radio button no longer compete with the option text.
- Keep the press target consistent when recording, adding a step in Elements or reselecting it in the case editor. Copying and watching still use the selected element.
- Preserve scoped controls in assistant drafts and check nested control labels before automatic exploration.

## 0.20.39

- Record a clickable row even when its caption shares the same ID. The workbench uses the control type to distinguish them.
- Locate an unnamed button by a unique text label inside it, including taps on the button padding. Ambiguous targets still require a choice before recording coordinates.

## 0.20.38

- Use a single pin to watch or unwatch a property in Elements. Undo restores the last removal. Add checks in the case editor. Existing checks are preserved.
- Finish recording where you started it. Save directly from review with a suggested name and a folder picker. The ⋯ menu offers editing, JSON export and discard.
- Save a case directly from a step form with Ctrl+S or ⌘S, or apply the change to a draft for more editing. Exiting prompts only for unsaved changes.
- Collapse a rule or sequence editor with Escape, save with Ctrl+S or ⌘S and undo a cancelled draft. Resending a request still requires confirmation.
- Use the activity bar at the top of the workbench to stop runs or pause AI exploration. Secondary finding actions are in ⋯.

## 0.20.37

- Select a GitHub Copilot model in AI exploration, in workbench settings or with the **Harmony Agent: Select Copilot Model** command. The list comes from VS Code when you open the picker.
- Choose on first use if several models are available. The workbench remembers your choice on this machine and asks you to select again if that model becomes unavailable.
- See the active model during Copilot tasks and on phone task results, recording suggestions and AI explanations.

## 0.20.36

- Start each recording in **Elements** mode. Switch to **Coordinates** before recording or at any point during a recording.
- If an element cannot be identified, choose whether to use coordinates for that step. The preview waits for confirmation. For a touch already made on the phone, the choice only affects what gets saved.
- Keep earlier steps and available checks when switching modes. Review mixed recordings before saving or replaying them.

## 0.20.35

- Detect HDC, the Harmony Agent CLI and Python when opening the workbench in a trusted workspace. Save detected paths in user settings when writable. Keep manual overrides and selected project runtimes.
- Find common DevEco Studio, Homebrew and Python installations on macOS even when launching VS Code from Finder. Ask before using a project's `.venv` CLI and remember the choice only in that workspace.
- Include the Harmony Agent runtime in the VSIX so the workbench can use local Python 3.10+ without a separate CLI installation. Device access still requires official HDC.
- Run **Harmony Agent: Detect and Configure Tools** to review paths and see which tools are missing.

## 0.20.34

- Check the active phone and stop a replay, a pytest task, debugging, exploration or a manual network capture from any tab. A disconnected session stays offline until you reconnect or select another phone.
- Keep completed steps and flag unconfirmed input in interrupted runs. The pytest settings, library and report show the same phase-based outcome.
- Insert actions and checks by hand. Confirm before discarding step or case edits, and select a phone without losing a draft. Mixed gestures have readable breakpoint labels.
- Distinguish the selected control from the locator match. Editing text pauses automatic sampling. Narrow workbenches can collapse the preview to show control details.
- Save assistant actions as control workflows. Review earlier tasks for the selected phone, refresh changed source files before exploration and recheck eligible starting assertions.
- See actual resend routing, retain independent rule edits, keep the selected capture app when switching to a timed capture, and return to the original report step.

## 0.20.33

- Start a recording from one button. The first phone touch or preview action selects the input source. Save stable control matches as locators and other supported gestures by screen position.
- Select multiple case steps using the selection button or a mouse hold. Save the selected steps as a section or delete them as one undoable edit.
- Use the same mouse hold, right-click and select-all controls across batch-action lists. Switching views, changing filters or using another control exits selection mode.
- Open apps and take screenshots from Settings in Elements. Disconnect and reconnect the workbench device session from the phone preview.
- Choose a rule group in the case's Given. Run once with it off from run settings, or turn off manual mocking from the test gateway. New workspaces start with an empty rule-group library.

## 0.20.32

- Enter step feedback, then review the proposed actions and assertions in AI Exploration. Manual operation and locator editing is available from the same step.
- Explore case feedback, step revisions and pending insertions together in workflow order. Each description can produce multiple executable steps.
- Review the combined draft and replay the exact candidate from the case’s starting state before saving it as a runnable version.

## 0.20.31

- Write a step description or insert a saved case reference at any position. Start a new case in Tests or extend an existing recording.
- Save descriptions as a case draft. Generate and review executable actions and checks in AI Exploration, then apply them to the original row.
- Replay the available preceding steps or start from the current phone screen. Finish pending descriptions before running the whole case or exporting it to pytest.

## 0.20.30

- Insert Given, When, or Then at any step boundary. A Given can check a condition, prepare the device state, or reuse a saved case.
- Combine recorded gestures and control steps in one workflow and report using runtime 0.1.0a11. Legacy coordinate-only recordings retain their native replay.
- Keep the workflow's explicit starting and final assertions in run settings.

## 0.20.29

- Choose an action, a check, or a reusable case from the same insertion point. Coordinate recordings can add gestures at any step boundary.
- Search for a reusable case first, then choose between a reference and independent steps. Preview the selected case on demand.

## 0.20.28

- Insert saved coordinate recordings into another coordinate replay case. References keep their saved gestures and delays.
- Choose **Insert reference** or **Copy as local steps** directly from inline search results.

## 0.20.27

- Search for a reusable case at the selected step boundary. Accept the highlighted reference with Enter, open a preview when needed, or undo the insertion from the draft.

## 0.20.26

- Choose the insertion point from a step’s context menu or from the case-step header. Browse the case library and preview the chosen source in the main Tests area.
- Open step-specific exploration in the AI Exploration tab, with separate views for an AI task, a control check, and past results. Return to the same case to review and save edits.

## 0.20.25

- Insert a saved case or a reusable section at a step boundary, including inside a branch or loop. A reference uses the version saved in the calling case.
- Find references and affected cases, review source updates, and keep, replace, or copy the saved steps when a source is unavailable.
- Explore from a case position or the current phone screen, verify selected controls, and add reviewed steps or checks to the case draft.

## 0.20.24

- Generate executable step repairs from recorded controls, including an extra tap when a new screen interrupts the flow.
- Open a proposed change as an editable draft, including for cases awaiting starting conditions or final assertions.
- Supplement a locator diagnosis with the current phone screen and preserve the original final checks during verification.

## 0.20.23

- Save same-name cases in separate directories, including when an earlier case has been removed from the library.
- Edit a step’s action and parameters from its row or context menu, and choose overlapping controls on the device preview.
- Release the workbench’s device sessions after unsuccessful runs while keeping their recorded evidence.

## 0.20.22

- Restore the Harmony Agent Activity Bar icon. It opens the editor workbench and shows the project tree.

## 0.20.21

- Diagnose failures with the saved failing page, preceding step, a prior passing run, and relevant local HTTP errors.
- Review, verify, and apply grounded locator replacements or page readiness checks from the failure report.

## 0.20.20

- Use case intent, recorded page context, and existing checks when suggesting BDD step names, groups, and roles.
- Pick a replacement locator directly from the phone preview while editing a step.

## 0.20.19

- Open the workbench from the phone icon in the Explorer's project toolbar.

## 0.20.18

- Open the workbench from the status bar and keep the selected VS Code sidebar in place.

## 0.20.17

- Show BDD roles in execution order, including prerequisites and assertions within a workflow.
- Insert a check after a step and choose its BDD role. AI can suggest roles along with step names and groups.

## 0.20.16

- Organize BDD step names and groups with AI. Review the suggestions before saving the case.
- Rename, duplicate, delete, and reorder steps from their context menu. Pick a replacement locator from the current phone page.
- Align the exploration mode, checkpoint, and rule-group controls with their labels.

## 0.20.15

- Review the first failure and decide whether to keep the case, investigate the page, or verify a replacement locator.
- Find the optional HTML export under run or exploration evidence.

## 0.20.14

- Open local workflows while device discovery and case indexing run in the background.
- Clear the network request history with Undo. Favorites stay available.
- Keep manual capture active while the profiler is still running and identify captures ended by the device.

## 0.20.13

- Share a trusted workspace's Python, CLI, source directory and HDC across the workbench, pytest and MCP using `.harmony-agent/runtime.json`.
- Revalidate saved configuration changes and keep the current runtime until active work finishes.

## 0.20.12

- Duplicate a test case from the library or remove its entry with Undo. Eligible case folders can also be moved to Trash after confirmation.
- Improve drag ordering for editable lists and add copy actions to retained network content.
- Refine the live device controls and network detail layout.

## 0.20.11

- Inspect and operate a connected HarmonyOS device from the live preview.
- Record workflows, replay them from the workbench or pytest, and inspect saved step evidence. Interactive workflow debugging uses the `0.1.0a10` runtime.
- Inspect network activity from test apps or imported HAR files. Preview and apply mock rules through the local test gateway.
- Keep manual testing available without a model provider. Enable Copilot or Codex separately for AI assistance.
