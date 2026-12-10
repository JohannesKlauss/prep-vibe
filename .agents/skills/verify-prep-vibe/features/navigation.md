# Search and navigate notes

Find notes by title or passage, follow an embedded reference to its source, and keep notes open in tabs across launches.

## Sub-features

- `search-entry` opens Search Notes and returns focus to the draft on dismissal.
- `search-passage` jumps to a content match and puts the passage in view.
- `navigate-source` opens linked prose or a stat sheet at its source for editing.
- `navigate-tabs` switches and closes tabs, then restores saved order and selection.

## How to get to it (user POV)

- Open search with the title-bar **Search Notes…** button, ⌘P, or **Go → Search Notes…**. Enter a query and choose a result by click, by arrow keys and Return, or by its displayed ⌘number shortcut.
- Follow a local link with ⌘click or **Go → Follow Link** (⌘Return) while the caret is on the link. Embedded blocks can offer **Open source note**. Use **Go → Return to Draft** (⇧⌘Return) to go back after following a link.
- Click a tab or press its ⌘number shortcut. Use the tab’s **Close** control or press ⌘W to close the active tab.

## Driving it with WebdriverIO

Preconditions require an idle shared guest. Each native scenario starts with its own local fixture.

- **Search for a passage.** Run `pnpm test:native -- --mochaOpts.grep 'keeps modal focus and opens a text-only match at its passage'`. From **Departure**, open search through the Go event seam. Enter `Telemetry checksum confirmed` in `input[role="combobox"][aria-label="Search Notes"]` and wait for the `content` group. Press ⌘1 and check that **Archive** is active, the editor has focus, and the matching heading is in the scrolled viewport. The same test checks that search leaves a New Note modal focused.
- **Search button and menu.** In a WebdriverIO campaign, click `button[aria-label="Search Notes…"]` and wait for the same combobox. Type the fixture’s passage and choose the matching option by click or Return. To verify physical ⌘P and the Go menu, activate those entries in the ordinary guest bundle. For the title and content groups, `relay` in the Glass Station fixture exercises both.
- **Follow a source and save it.** Run `pnpm test:native -- --mochaOpts.grep 'opens a clue and a stat sheet for immediate editing'`. Open the linked sources, type `Confirmed: ` into the clue and edit the NPC’s Hits to 17. Check the two saved source files, exact session bytes, and refreshed embeds after relaunch. Keep the three `linked-source-*.png` screenshots.
- **Restore tabs.** Run `pnpm test:native -- --mochaOpts.grep 'restores tab order and selection after relaunch'`. Open **Draft**, follow **Gallery** and **Archive**, and use ⌘1 then ⌘2 at the points in the spec. The next launch restores `Draft`, `Gallery`, `Archive` with **Gallery** selected. After removing the disposable `Gallery.md`, the next launch restores **Archive**. For the close path run `pnpm test:native -- --mochaOpts.grep 'keeps background writes and recovery attached to their own tab'`; it checks ⌘W and Retry when the active draft is unwritable. For pointer checks use `[role="tab"]` and `button[aria-label="Close Gallery"]` with **Gallery** active.

## Gotchas

- The native search spec exercises the Go event seam. The ordinary bundle is needed to verify the AppKit accelerator or menu item.
- The embedded driver’s `commandClick` helper dispatches modifier-click events. Use guest input for physical modifier-click verification.
- Search results update asynchronously. Wait for the result group or status, then verify the passage is in view.
- The relaunch scenario gives WebKit time to flush the stored tab layout before closing the window.
