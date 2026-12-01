# Issue #24 editor prototype

Which standalone macOS editor layout lets a GM keep writing while moving between linked notes? This throwaway browser prototype uses a synthetic Mothership scene from *The Glass Station Files*. All three layouts edit the same in-memory notes.

## Review

The GM approved the [interactive prototype in the installed app](http://127.0.0.1:53193/projects/prep-vibe-24-write-and-link-c845/conversations/9559edcb-3ca7-40f9-9275-f9673abc78c0/files/index.html). The [archived screen board](screens/index.html) is an offline copy of that version.

## Run the development preview

From the repository root on macOS:

```sh
open .scratch/gm-campaign-companion/prototypes/issue-24-editor/index.html
```

The file also opens directly in a browser. Use the bottom switcher or add `?variant=A`, `?variant=B`, or `?variant=C` to the URL. Open `writing-flow.tldr` with **File → Open** in tldraw to edit the wireflow. The `.tldr` file passed the [tldraw import parser](https://github.com/tldraw/tldraw/blob/main/packages/tldraw/src/lib/utils/tldr/file.ts).

| Layout | What it puts in front of the GM | What to watch for |
| --- | --- | --- |
| A · Inline editor | Formatted writing canvas and a campaign note rail. | Can the GM write without thinking about markup and still find related notes? |
| B · Side-by-side source | Markdown on the left and a live formatted preview on the right. | Does seeing both views justify using half the window for each? |
| C · Focused paragraph | One source paragraph in a full-width rendered document. Quick lookup replaces the rail. | Does the active paragraph clarify what can be edited, or does the change in type and wrapping interrupt writing? |

## Run the same trial in each layout

1. Choose a layout. Open **Trial guide**, then **Reset sample**. Close the guide if it covers the note.
2. Continue the **Opening Beat** in *Signal at Glass Station*. Type “The recording says their names.”
3. Select “their names”, press **⌘B**, and press **⌘⇧M** to compare formatting and Markdown. Leave the caret where you want the link.
4. Type **@The Relay Gallery** and press **Enter** to link the existing note. The suggestions open at **@** while you keep typing in the paragraph.
5. Press **⌘↵** to open the link, then **⌘⇧↵** to resume the draft. Continue typing in the restored paragraph.
6. Type **@Voice Archive**, use the arrow keys to select **Location**, and press **Enter**. Follow the link, fill in the first impression, and return. Try **@Dock Warden** as an **NPC**. Use **⌘⇧K** to find and open *Relay Custodian*, then return again.

Record which layout you would use for real prep, where you reached for the mouse, and whether you had to look for your place or fix the text after a return. Reset before trying the next layout. The status line shows the note, view, paragraph, caret or selection in Markdown, and Back history depth.

## Trial result and spec direction

The GM chose **A · Inline editor** for real drafting and approved the feel of the caret-anchored **@** picker and typed note creation in the installed app. Carry forward the continuous formatted canvas, campaign notes rail, and one-shortcut access to Markdown source. **B** and **C** remain archived as comparison layouts.

The keyboard trial passed in Chromium and WebKit across the three layouts with both a newly created note and an existing note. It verified continued typing at the restored caret, source inspection, lookup, cancellation, and following existing wikilinks. A separate offline Chromium run restored a nonzero scroll position and keyboard focus in the inline variant. Native Mac shortcut behavior still needs implementation-level verification.

Carry these exercised behaviors into the spec.

- Type **@** in the draft to open suggestions at the caret. Prioritize existing matches. For a new name, show **NPC**, **Location**, and **General note** in the same list. Require a deliberate type choice. Create the corresponding Markdown template, replace **@name** with the link, and leave the GM in the draft. Keep **⌘⇧K** for quick lookup.
- Use one Markdown model across formatted and source views. Keep the selection and writing position during a mode switch.
- Save the source note, paragraph, selection or caret, view, and scroll when following a link. Restore them together and return keyboard focus to the editor. **Esc** dismisses suggestions and keeps typed text. Cancelling quick lookup restores the same writing position without adding a Back entry.
- Follow existing wikilinks and write new relative Markdown links. Repairing renames, external edits, and durable autosave are part of the portability contract in [issue #23](https://github.com/JohannesKlauss/prep-vibe/issues/23).

The prototype resets on reload. It uses a small Markdown subset and simulates document state in memory. The sample is synthetic and trims print directives and unrelated sections from the source fixture. Real campaign files, filesystem events, full Markdown fidelity, and native macOS integration belong to the implementation and acceptance exercise. [Issue #24](https://github.com/JohannesKlauss/prep-vibe/issues/24) · [Issue #25](https://github.com/JohannesKlauss/prep-vibe/issues/25)

The template headings are examples for the trial. A later AI-assisted creation guide can take the selected note type as context and help fill the resulting note.
