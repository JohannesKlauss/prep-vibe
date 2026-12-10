# Delete and restore notes

Preview incoming references, move a note to the Mac Trash, and restore the saved file using Undo.

## Sub-features

- `delete-preview` groups incoming references and returns focus to the row on cancellation.
- `delete-trash` saves pending edits before moving the file and adjusts the open tabs.
- `delete-backlinks` removes link destinations, definitions, embeds, or Room parents as listed in the preview.
- `delete-undo` restores the trashed file at its original path and reports an occupied path.

## How to get to it (user POV)

- In the Notes Rail, right-click a note and choose **Delete**, or focus the note row and press Backspace.
- Review the **Delete …?** dialog and select **Move to Trash**, **Cancel**, or Escape.
- After deletion, use ⌘Z or **Edit → Undo**, then choose **Restore**.

## Driving it with WebdriverIO

Preconditions require an idle shared guest. Use the disposable linked fixtures because the scenarios rewrite Markdown and touch the guest’s Trash.

- **Preview and cancel.** Run `pnpm test:native -- --mochaOpts.grep 'opens the same confirmation from right-click and Backspace'`. The scenario opens **Delete** by both routes on `button[data-rail-note="Locations/Target.md"]`, then cancels once with the button and once with Escape. Check **Incoming references**, source paths, row focus, and unchanged notes. Backspace in the editor still edits the draft.
- **Trash and restore.** Run `pnpm test:native -- --mochaOpts.grep 'restores the saved Trash item with Undo'`. Confirm through `button=Move to Trash` with a save pending. Verify the newest bytes in the fixture’s uniquely named Trash item and the selected remaining tab. Use ⌘Z and `button=Restore`; check the occupied-path alert, then verify the original pathname, bytes, and inode on successful restore. Use the ordinary guest bundle to exercise **Edit → Undo** from the menu.
- **Rewrite incoming references.** Run `pnpm test:native -- --mochaOpts.grep 'cleans up embeds, links and Room parents and restores only the Location'`. Compare the grouped preview with the edited source bytes after Trash and after restoring the Location. Check that the restored Location appears and that the backlink edits persist. Run `pnpm test:native -- --mochaOpts.grep 'keeps backlinks on Trash failure and reports cleanup failure after deletion'` if the change affects error handling.

## Gotchas

- In the editor, Backspace deletes text. Focus the rail button by its relative path before testing deletion.
- Undo restores the file from Trash. Expect the cleaned source notes to stay edited.
- Clean up only the identifiable Trash items created by a disposable fixture. Other guest Trash items can belong to earlier sessions.
