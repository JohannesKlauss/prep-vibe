# Milestone 1 interaction handoff

Implementation handoff for [approved design r4](README.md) on [issue #28](https://github.com/JohannesKlauss/prep-vibe/issues/28). [Issue #26](https://github.com/JohannesKlauss/prep-vibe/issues/26) defines behavior. The [editable tldraw flow](writing-flow.tldr) follows that contract through the synthetic _Glass Station Files_ campaign.

## Window and commands

Use the native macOS window, menu bar, folder chooser, and conflict sheet. Place a full-height notes rail beside the continuous editor. Give the editor’s title area the same background as its canvas. The canvas owns heading, paragraph, list, emphasis, link, and inline-code editing. NPC, Location, and General notes share the canvas and preserve their document order.

The empty window offers **Open Campaign Folder…**. Open an existing folder in place. If it contains no Markdown, center **No notes yet** and the active shortcut list in the window. **⌘N** opens the centered **New Note** dialog with the creation option from the inline `@` picker. If access fails, put the reason and **Choose Folder…** beside the empty state. A cancelled chooser leaves the previous window and focus intact.

| Action                            | Key                    | Where to find it                                         |
| --------------------------------- | ---------------------- | -------------------------------------------------------- |
| Open campaign folder              | ⌘O                     | File menu and empty window                               |
| Create a General note             | ⌘N                     | File menu and empty campaign shortcut list               |
| Search notes by title or path     | ⌘⇧K                    | Go menu and contextual footer                            |
| Show Markdown or formatted editor | ⌘⇧M                    | View menu and contextual footer                          |
| Link a note while writing         | @                      | At the insertion point and in Edit → Link Note           |
| Follow the link at the caret      | ⌘↵                     | Go menu, link context menu, and footer when applicable   |
| Return to the draft position      | ⌘⇧↵                    | Go menu and footer when history is available             |
| Preview the link at the caret     | ⌘⌥↵                    | View menu, link context menu, and footer when applicable |
| Bold, italic, undo and redo       | Standard Mac shortcuts | Edit or Format menu and text context menu                |
| Toggle notes rail                 | View menu command      | View menu and a compact sidebar control                  |

Float the active shortcuts in muted 11 pt text at the bottom right and brighten the group on hover. In the draft show **@ Link Note**, **⌘⇧K Lookup**, and **⌘⇧M Markdown**. Show **⌘↵ Follow** when the caret is in a resolved link. Show **⌘⇧↵ Return** when history is available. While a picker is open, prioritize **↑↓ Select**, **↵ Link** or **↵ Create and Link**, and **Esc Dismiss**. Group key and label as a single unit when the window narrows. Keep all commands discoverable in menus. Show a distinct focus treatment for controls, the active picker option, and the editor caret or selection. Support standard Mac text navigation and input composition.

The **Search notes…** field at the top of the notes rail filters titles and folder paths as the GM types. Keep results in their folder groups and reveal matching notes inside collapsed folders. **Return** opens the first visible result. **Esc** clears the search and restores the previous folder disclosure state. Keep the current note and editing position while filtering. Show **No matching notes** when the search is empty of results.

## Linking, lookup, and exact return

1. Type `@` and continue typing in the document. Open one picker beside the caret. Match titles and paths, put existing notes first, and show a muted path when rows need disambiguation. Keep keyboard input in the editor and announce the active option to assistive technology. Arrow keys move the active option. Enter commits the explicit selection.
2. Select an existing note to replace the active query with a relative Markdown link. A new valid title exposes **Create “[name]” as** with **NPC**, **Location**, and **General note**. Commit the selected type and replace the query after creation succeeds. Keep the draft open, position the caret just after the linked label, and allow immediate typing. Following works from within or immediately after a newly inserted link.
3. If the proposed path exists, show the full relative path and **Link Existing** and **Choose Another Name**. Keep the original query and selection when the user chooses another name. If creation fails, retain the query and allow retry. Escape closes the picker and keeps the text already typed.
4. Open quick lookup with **⌘⇧K**. Focus the query and show title and path for results. **No matches** keeps the query editable and Escape available. On selection, open the destination and preserve a return point. On cancellation, restore the previous editor position and focus, with the same history.
5. Before following a link or choosing a lookup result, record the source note, logical source range and selection direction, view, editor viewport position, and focus. On return, resolve the source range in the appropriate formatted or Markdown view, restore selection or caret, restore scroll after layout and focus are settled, and let the next keystroke edit the draft. Preserve the same range when switching views.

| Linked context                     | Presentation and behavior                                                                                                                                                                                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Hover or **⌘⌥↵ Preview Link**      | Compact anchored preview from current note content. Show title, type when known, and a short excerpt. For NPC show Role and Wants when present. For Location show First impression. Escape dismisses and restores the initiating focus. Hover leaves editor focus and scroll intact. |
| Missing or ambiguous link          | Retain its label and markup. Use a distinct underline treatment and give the reason and a lookup affordance in the preview and link context menu. Show matching paths when a destination is ambiguous.                                                                               |
| Picker or preview at a window edge | Flip above the anchor if needed, then clamp to the editor bounds. Keep the anchor line visible. Use a scrollable response area for long results and one contextual surface at a time.                                                                                                |

## New note anatomy

| Type         | Directory | Starter layout                                                     |
| ------------ | --------- | ------------------------------------------------------------------ |
| NPC          | `NPCs`    | Title, **At a glance**, editable **Role** and **Wants**, **Notes** |
| Location     | `Rooms`   | Title, **First impression**, **Features**, **Complications**       |
| General note | `Notes`   | Title followed by a blank writing paragraph                        |

Use the leading heading as the title when available and the filename otherwise. Recognized type frontmatter selects the NPC or Location layout. Use the standard canvas for other files. Markdown source shows the underlying frontmatter and link syntax. The selected label and surrounding prose remain editable in both views.

## Campaign appearance

Open **Campaign Appearance…** from Settings at the bottom left. Give the first campaign charcoal surfaces, a faint violet accent, and 18 pt Charter prose. Offer daylight and alternate accents, system sans for prose, and 21 pt text for quick reading across the table. Use clear headings, short paragraphs, left alignment, and a moderate line measure to support scanning. Store appearance by campaign identity independently of its Markdown. Changing appearance preserves the active note and selection.

## Save and recovery states

| State               | Visible UI                                                                                                                                                                                                                      | Result                                                                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Saved               | Quiet footer with current keyboard commands                                                                                                                                                                                     | Editing continues.                                                                                                                                                                                                                                   |
| Saving              | Brief status when a write remains pending                                                                                                                                                                                       | The editor remains usable.                                                                                                                                                                                                                           |
| Write failed        | Persistent **Couldn’t save changes** above the footer with the reason and **Retry**                                                                                                                                             | Retain the pending draft. Retry rechecks the disk version. Announce the first failure without moving focus.                                                                                                                                          |
| Clean external edit | Update the note and preview when the file refreshes                                                                                                                                                                             | Keep the current position when it maps to the refreshed content.                                                                                                                                                                                     |
| Conflict            | Document sheet titled **This note changed outside Prep Vibe**. Show the note path and the two versions with source labels. Present **Keep External Change** and **Keep Prep Vibe Change** with no preselected overwrite action. | Keep both versions while the choice is pending. Apply the choice against the current disk revision, refresh the editor and previews, and restore editor focus. If a write fails or the disk changes again, retain both versions and expose recovery. |

## Review script

1. Open _The Glass Station Files_. In **Opening Beat**, type “The recording says their names.” Scroll until the paragraph is below the top of the editor. Link **The Relay Gallery** through `@` and create **Voice Archive** as a Location. Continue writing after each insertion.
2. Select part of a link label, show Markdown, follow the link, and return. Confirm the same note, selection or caret, source view, scroll, and editor focus. Type immediately. Repeat once from formatted view and try the other note types.
3. Preview **Relay Custodian** and inspect a missing link. Open lookup, try a query with no results and cancel. Exercise the duplicate path state and both recovery actions.
4. Review the narrow window with the rail hidden or shown by command. Check focus contrast, long note titles and paths, picker placement, and shortcut footer priority.
5. Induce a save failure and retry. Review both choices in the external-edit sheet on fresh copies. Production disk persistence and offline behavior are verified in the [installed-app exercise](https://github.com/JohannesKlauss/prep-vibe/issues/25#issuecomment-7316442483).
