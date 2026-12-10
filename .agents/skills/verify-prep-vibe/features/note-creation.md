# Create and link notes

Create a standalone note from the New Note sheet, or create a note and insert its link while staying in the current draft.

## Sub-features

- `create-first` creates the first Markdown note in an empty campaign and focuses the editor.
- `create-typed` creates an NPC or Room starter and reopens it with the correct note type.
- `create-link` creates a destination and saves its relative Markdown link in the source.
- `create-collision` surfaces an occupied destination while preserving the original file and pending title.

## How to get to it (user POV)

- Open a campaign and use **File → New Note…** or ⌘N. Enter a title, pick a note type, and submit with Return or the form’s submit button.
- In the editor, type `@` and a title. Choose **Create “…”…** if shown, then select the note type and use Return or click the type to create and link.

## Driving it with WebdriverIO

Preconditions require an idle shared guest. Each recipe supplies its own disposable campaign.

- **First note and occupied path.** Run `pnpm test:native -- --mochaOpts.grep 'creates the first note in an empty campaign and opens it ready to write'`. Open the folder, wait for `h1=No notes yet`, and send ⌘N. The scenario submits `Existing` through `dialog button[type="submit"]` after seeding `Notes/Existing.md`. The dialog shows that path in its alert, the title stays in the dialog, and the file bytes remain intact. The test then submits `Opening Scene`, checks that its Notes Rail row is current and the editor is focused, types `The crew arrives.`, and checks the exact bytes in `Notes/Opening Scene.md`.
- **Typed starters.** Run `pnpm test:native -- --mochaOpts.grep 'creates Unicode NPC and Room notes'`. The scenario uses ⌘N, `dialog input`, the selected `[role="option"][aria-selected="true"]`, and Return. After relaunch, it checks both rendered types and the stored frontmatter and starter text for `Écho 船` and `Dépôt 冷蔵`.
- **Create from a draft.** Run `pnpm test:native -- --mochaOpts.grep 'writes exact Unicode PFM and resolves a folder-scoped link after reopen'`. In **Link Draft**, type `@` after `Record.`, enter `Écho [船] #2?`, and accept the General note choice. The focused source editor stays editable. The test verifies both files byte for byte, preserves the similarly named NPC, and sees the link resolve in the reader after relaunch.
- **File menu and pointer entries.** Select **File → New Note…** in the ordinary guest bundle. For an inline pointer run in a WebdriverIO fixture, click the `.note-type-picker` create button when offered and choose the desired `[role="option"]`. Check the same focused editor and stored bytes for the corresponding path.

## Gotchas

- A duplicate title can refer to an existing note in a different folder. Check the actual relative paths.
- Use a scratch fixture for occupied-path setup. The alert should keep the attempted title available for correction.
- The Unicode inline scenario injects paste data at the WebView boundary. Use the guest clipboard UI when claiming system clipboard verification.
