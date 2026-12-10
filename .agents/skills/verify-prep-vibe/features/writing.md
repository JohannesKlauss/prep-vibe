# Write and save Markdown

Edit Markdown in the writing screen, undo and redo after autosave, and recover from a failed save without losing the open draft.

## Sub-features

- `write-bytes` preserves hidden frontmatter, comments, and mixed line endings around edits.
- `write-history` preserves changes and selection through Undo, Redo, and reopening.
- `write-pending` accepts edits during a pending save and persists them in order.
- `write-retry` keeps the draft editable and saves outstanding input when Retry succeeds.

## How to get to it (user POV)

- With a campaign open, choose a Notes Rail row or an existing tab and edit in the writing screen.
- Use ⌘Z or **Edit → Undo** and use ⇧⌘Z or **Edit → Redo**.
- Choose **View → Toggle Reading Mode** or ⇧⌘E to inspect the rendered note or return to editing.
- If autosave reports a failure, use **Retry** in the notice.

## Driving it with WebdriverIO

Preconditions require an idle shared guest. The standard fixture adds `Draft Fidelity`, `Overlapping Saves`, and `Retry Draft`.

- **Edit, undo, redo, reopen.** Run `pnpm test:native -- --mochaOpts.grep 'preserves source bytes and restores the backward selection'`. The test selects `button=Draft Fidelity`, edits with WebDriver keys and a pointer selection, then undoes and redoes. Compare the file bytes after each action and confirm `BeforeAfter!` on reopening the note.
- **Write during autosave.** Run `pnpm test:native -- --mochaOpts.grep 'keeps typing while a save is paused'`. In `button=Overlapping Saves`, pause the first save with the fixture control, type `A`, `B`, and `C`, and verify `OpeningABC` in the editor while the file still contains `Opening`. Release the pause and check the exact combined bytes and unmodified sibling files.
- **Recover a failed save.** Run `pnpm test:native -- --mochaOpts.grep 'keeps focus and saves all pending input once when Retry succeeds'`. Edit **Retry Draft** while the fixture makes its directory unwritable, then choose `button=Retry` after restoring write permission. Check focus and the exact bytes before retry, after retry, and after the next keystroke.
- **Read the edited note.** Run `pnpm test:native -- --mochaOpts.grep 'preserves rich block boundaries and renders intraword formatting'`. The scenario toggles reading with ⇧⌘E and checks the rendered section, emphasis, and link code. For a round trip through the View menu, toggle it twice in the ordinary guest bundle and check that the edit is still visible.

## Gotchas

- The displayed prose omits some source syntax. Read the file to check byte fidelity.
- Use the fixture’s pause marker and wait for the byte assertions instead of sleeping for autosave.
- Restore temporary write permissions in teardown so the fixture can be removed.
