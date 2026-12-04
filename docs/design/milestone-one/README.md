# Prep Vibe milestone one design review

The GM approved **r4** for milestone-one macOS implementation on December 2, 2026. Use this revision for [issue #28](https://github.com/JohannesKlauss/prep-vibe/issues/28). The review uses _The Glass Station Files_, a synthetic Mothership campaign.

Open [board/index.html](board/index.html) from a local checkout to review the approved interactive board. The [editable Local Codex project](http://127.0.0.1:50495/projects/prep-vibe-28-milestone-1-macos-design-2030/conversations/b081241e-d04e-4e3d-9910-9f2fecce6f6f/files/index.html) is available on the design Mac. Use the top row to switch between the live draft, the compact window, and the other review states. The mockup simulates folder access, saves, and external edits with sample data.

## Walk through the draft

1. In **Draft**, put the caret after “The recording says their names.” Type a space and `@The Relay Gallery`, then press **↵** to link the existing note.
2. Type a space and `@Voice Archive`. Use **↓** to select **Location** and **↵** to create and link it. Continue typing in the same paragraph.
3. Use **⌘↵** at the link to open _Voice Archive_. Try **⌘⇧↵** to return and type immediately. Repeat with a selection in Markdown source using **⌘⇧M**.
4. Hover _Relay Custodian_ for a preview. Search for `Relay` in the notes rail, then press **Esc** to clear the filter. Open quick lookup with **⌘⇧K**, search for a title or a path, and press **Esc** to return to the draft position.
5. In **Create & link**, select **Duplicate path**. Use **Folder opening** and **Save & conflict** for the failure states and the two conflict choices.
6. Open **Settings → Campaign Appearance…** to compare Charter with system sans or switch between dark and daylight. Use **Narrow window** to review the rail as an overlay.

## Implementation references

- [Interaction handoff](interaction.md) covers commands, focus, note layouts, and recovery states.
- [Editable tldraw workflow](writing-flow.tldr) shows the writing and recovery paths. Use **File → Open** in tldraw.
- [Design system](../../../DESIGN.md) defines color, typography, spacing, and component geometry. The Local Codex board includes editable styles and a component reference.
- [Earlier interaction trial](prototype/index.html) records the first keyboard prototype and its recovery simulations.
- [Milestone behavior contract](https://github.com/JohannesKlauss/prep-vibe/issues/26). [Implementation and installed-app acceptance](https://github.com/JohannesKlauss/prep-vibe/issues/25#issuecomment-7316442483).

## Revision identity

The approved r4 board fingerprint is `f1fb385f961f21f38f9f1b9f5272b976657a37f963647b115636a27f5a60ce30`. It hashes the SHA-256 manifest of `index.html`, `styles.css`, `design.js`, `editor.js`, and `board.js` in that order.
