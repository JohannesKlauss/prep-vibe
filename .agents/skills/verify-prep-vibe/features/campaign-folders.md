# Open and switch campaigns

Prep Vibe opens a local campaign folder, groups its Markdown notes in the Notes Rail, and remembers the folder across launches.

## Sub-features

- `campaign-open` opens a folder and shows its note groups or the empty-campaign screen.
- `campaign-switch` changes folders from the File menu and preserves the current note and focus when the picker is cancelled.
- `campaign-reopen` restores the remembered folder or prompts for a replacement if it is unavailable.
- `campaign-read-error` keeps the current note visible when another note can no longer be read.

## How to get to it (user POV)

- Click **Open Campaign Folder…** at startup. Select a folder and open a note in its Notes Rail group.
- With a campaign open, choose **File → Open Campaign Folder…** or press ⌘O.
- After a missing-folder prompt, click **Choose Folder…**.

## Driving it with WebdriverIO

Preconditions require an idle shared guest and the built-in Glass Station fixture.

- **Open and read.** Run `pnpm test:native -- --mochaOpts.grep 'opens a Markdown-only campaign and reads the measured session'`. The scenario waits for the enabled `button=Open Campaign Folder…`, opens it and selects `button=Signal at Glass Station`. The writing screen shows the note heading and `The receiver repeats the crew manifest until the station answers`. Keep `native-tests.png` and the run log.
- **Fail to open a stale row.** The same scenario replaces the disposable `Dispatch Notes.md` with a symlink outside the campaign and clicks `button=Dispatch Notes`. Expect the read error in `[role="alert"]` and the previous heading to stay visible. The test removes the symlink and restores the original file.
- **Use the system chooser.** For the native menu, cancellation, and remembered-folder paths, run `pnpm native:vm app` and follow the [installed walkthrough](../../../../README.md#installed-walkthrough) using two temporary copies of `test/fixtures/glass-station` in the guest. Keep the current note open while cancelling the menu and shortcut entries. Quit and reopen to see the last folder. Quit, move that copied folder, then reopen and select the other copy with **Choose Folder…**.

## Gotchas

- The test bundle routes the chooser to the synthetic campaign. Use the ordinary app to exercise AppKit’s chooser and cancellation.
- A campaign that remembers a folder can bypass the startup button. Start fresh for the first-open path.
