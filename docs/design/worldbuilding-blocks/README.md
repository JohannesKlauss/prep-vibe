# Markdown blocks and passage anchors · Design v3

Approved design for [issue #74](https://github.com/JohannesKlauss/prep-vibe/issues/74). Open the [interactive preview](prototype/index.html) and use **Signal Under Glass** or **Block catalog** to see the approved Inline layout. Use **The Relay Gallery** at the compact window width to review a long field label and a linked value. **Source fallbacks** shows a partially structured list and a missing closing delimiter.

## Approved layout

Use **A · Inline**. In the Session, italic Read Aloud prose gives the GM a clear place to start speaking. The Stat Sheet puts its stats on one wrapping line above Actions. In the NPC note, its heading reads **Stat sheet** because the note already identifies the owner. The treatment keeps the same information order in Dark and Daylight.

| Compared layout | What the review showed |
| --- | --- |
| A · Inline | Read Aloud, Stat Sheet, and Info Box share a quiet fill and inset. Tight label–value pairs keep the reference blocks compact. |
| B · Margin labels | The body starts farther in. Titles and spoken text wrap earlier, and the margin structure collapses as the writing canvas narrows. |
| C · Reference cards | The boxed reference gives way to columns when there is room. The long linked exit competes for width with nearby facts. |

## Block catalog

| Block | Presentation |
| --- | --- |
| Wants and Requests | Ordinary section heading followed by a Markdown task list. Give separate wants and requests their own checkbox. Strike through checked item text in Edit and Read. |
| Faction Stance | Ordinary section heading and prose. Give an optional faction link the standard link treatment. |
| Clue | Ordinary section heading and prose. Lead with what can be discovered. |
| Loot | Ordinary section heading and unordered list. Write quantities in the item text and use ordinary links where relevant. |
| Lore | Ordinary section heading and paragraphs at the note's reading measure. |
| Read Aloud | An editable title and a persistent **Read aloud** label share a heading row and can wrap. A quiet neutral fill and 16 pt horizontal inset set off the spoken passage. Set the spoken paragraphs in italic using the note's configured face, size, and line height. |
| Stat Sheet | Use **Stat sheet** as the heading when the authored title matches the note title or is simply **Stat sheet**. A distinct title, such as an NPC's name in a Session note, supplies context. Run the stats inline as label–value pairs that wrap in order, and use tabular digits where available. A Weapon field can include its damage in the same value so the two stay together as the row wraps. Render Actions and other authored sections below the stats. Set the Actions list in the same 14 pt system type as the reference fields. |
| Info Box | Use an **Info box** label and one compact field per row in Inline. Keep each label beside its own value. Long labels, values, and the full linked text can wrap within the row. |

In Inline, use the same borderless neutral fill and 16 pt horizontal inset for all three rich blocks. Use the same 14 pt system type for reference labels and values. Distinguish labels with semibold weight and secondary ink. Put 6 pt between each stat label and value and 18 pt between stat pairs. In Info Box, let short labels size to their text and keep an 8 pt gap to the value. Cap long labels at 40% of their row so the value has room to wrap. Present the fields in Read as a description list with an associated heading. Keep the accent for links, checkboxes, caret, and focus.

## Editing and source

Use the shared PFM projection for both views. The formatted editor keeps the title, field labels, values, and body source-backed. Existing syntax reveal makes the authored title available even when the heading uses **Stat sheet**. For a writable note, toggling a task in Edit or Read changes its Markdown marker through the editor transaction, with ordinary undo and autosave. The Read view uses the existing link behavior. The HTML preview keeps sample edits and check states in memory and shows them in its Markdown tab.

```markdown
## Wants and requests

- [ ] Wants someone to witness the last broadcast.
- [x] Asks the crew to leave the relay powered until the message is sent.

:::ReadAloud[Entering the gallery]

Blue status lamps flicker in the observation glass.

:::

:::StatSheet[Relay Custodian]

- *Combat:* 45
- *Instinct:* 65
- *Hits:* 2
- *Weapon:* Arc probe (1d10 damage)

### Actions

- Offer the crew access if they agree to witness the last broadcast.

:::

:::InfoBox[Gallery access]

- *Deck:* 02
- *Emergency exit during decompression:* [Service corridor beyond the observation wing](<Service%20Corridor.md>)
- *Power:* Emergency only

:::
```

In PFM, `*Label:*` is strong text. The reference layout applies when each item in the first top-level unordered list has a nonempty strong label ending in a colon and a nonempty inline value. Keep source ranges for both spans and allow authored labels, inline formatting, and links. Keep content after the list in its original order. If the first list is absent or contains an incompatible row, apply the block header and render the whole body as ordinary Markdown. For an incomplete or unsupported directive, use the existing literal fallback. Verify the existing `NpcStatBlock`, `Callout`, and `Timeline` fixtures through the same entry points.

## Passage anchors

Use an explicit **Make Passage Linkable** editor action. A caret in ordinary prose targets its paragraph. A caret on a heading targets that section, from its heading through the content before the next heading at the same or higher level. A caret anywhere within a complete supported directive targets the whole directive, including its body. With a selection, resolve the target at the selection start and require the whole selection to fit within it. Use the beginning of the editable paragraph, heading text, or directive title as the focus destination.

Store one standalone `<!-- prep-vibe:block <uuid> -->` comment immediately before the target in its Markdown container. Bind the marker only to the next eligible parsed sibling with no intervening content or blank line. Start with top-level targets. Use the containing directive when the caret is in its body. For a passage in a list or quote, leave the draft and selection intact and report **Choose a paragraph, heading, or block outside the list or quote.** This preserves list tightness and quote syntax when recording a link.

Reuse an existing unique marker. Treat duplicate IDs as ambiguous and markers without an adjacent target as missing. Recognize standalone marker comments before concealment and use the shared parsed projection to validate their targets. Keep valid anchor lines hidden through the existing protection path. Route a new marker through the editor transaction and normal draft save so creation participates in undo and redo. Move the Markdown passage with its marker to keep its ID across renames and reordering. If the editor removes a target wholesale, preserve a separator after the orphaned marker so it cannot attach to the next passage. A copy that retains an already-used ID in the same note resolves as ambiguous. Resolution is scoped to the source note. Starter composition, embed insertion, and opening an embed at its source are specified in [#76](https://github.com/JohannesKlauss/prep-vibe/issues/76), [#80](https://github.com/JohannesKlauss/prep-vibe/issues/80), and [#82](https://github.com/JohannesKlauss/prep-vibe/issues/82).

## Implementation checks

Verify the long linked field at the 360 pt minimum window and the structured fallback list. The shipped component story should compare Edit and Read after changing a title, spoken paragraph, and a stat. Toggle a task in both views and verify the source marker, undo, and save and reopen. The bundled app check should exercise top-level anchor creation and reuse, document moves, undo and redo, save and reopen, duplicate IDs, literal lookalikes, UTF-16 offsets, and untouched bytes in mixed line endings.
