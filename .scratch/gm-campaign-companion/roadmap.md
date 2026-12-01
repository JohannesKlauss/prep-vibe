# MVP roadmap for the GM campaign knowledge base

## Destination

A standalone, Mac-first knowledge base that the GM chooses for daily writing, session prep, and offline table use. Its local Markdown files are authoritative. The same linked material drives the editor, reference sheets, print, and Codex. The MVP is proven by running one real Mothership session and carrying one approved consequence into the next prep. [North star for a local-first GM campaign companion](https://github.com/JohannesKlauss/prep-vibe/issues/21)

## Product decisions

- Write in a continuous Markdown editor with formatting rendered in place and quick access to source. Create, find, and follow links from the keyboard. Hover previews and inline blocks show information from linked notes. The prose, links, and structured source remain useful outside the app.
- Give reading, table reference, and print their own polished layouts. The GM writes the material and chooses what to include. The app supplies the typography, spacing, and layout.
- Use the locally installed Codex harness on request. Codex follows the same campaign links as the GM. Proposed edits appear in context and in a list that opens a visual diff in the affected file. The GM can revise, accept, or decline each change. The app checks for intervening edits before applying an approval.
- Keep writing, navigation, manual lookup, table notes, and PDF export available offline. Bring in a finished transcript from a recording or transcription service of the GM's choice. Keep a reusable player and character roster and record attendance for each session.

## Design workflow

1. **tldraw wireframes.** Walk through the feature with representative Mothership material. Sketch the main path, decisions, and transitions before designing the screens.
2. **OpenDesign screens and components.** Develop and reuse a visual language across the editor, reference cards, diff review, and table views. Explore how the same source reads as a compact reference, a full sheet, and on paper.
3. **Impeccable prototypes.** Try the interaction with the GM. Check keyboard flow, focus, editing around rich blocks, readability, and the states that affect the real task. Link the wireframes, designs, and prototype from the relevant Wayfinder ticket so the implementation spec can refer to the reviewed example.

## MVP milestones

### 1. Write and link campaign notes

Start with real campaign material and a keyboard-first editor prototype. Let the GM write freeform Markdown, switch between inline formatting and source, and find or create a linked note without losing their place. Make the local files and links readable in another editor. Use lightweight templates where they help the GM write facts, places, or loose ends.

**Try visually.** Write a scene, insert a link to a new note, follow it, and return to the same paragraph. Include quick lookup and an external note edit or rename in the exercise.

**Done when** the GM chooses the editor for a real draft, editing and lookup work offline, and the files, links, and writing survive the portability exercise.

### 2. Make one NPC work across views

Build on the file and link model from milestone 1. Use one real Mothership NPC note to exercise a hover preview, a compact linked reference inside prep, a full system-aware sheet, and a printed reference. Give the GM a built-in layout for each view. Use the NPC to discover what app-specific Markdown structure earns its place.

**Try visually.** Compare the NPC's inline reference, full sheet, and printed sheet side by side. Edit a detail in the source note and return to the prep draft.

**Done when** all four views reflect the source edit, the Markdown still makes sense in another editor, editing around the inline card feels natural, and the printed reference is legible.

### 3. Review Codex suggestions while writing

Use the editor and representative linked notes from milestones 1 and 2. Ask Codex to help on a real draft with the relevant passages and campaign references. Support an inline proposed addition and a changes list that opens the affected note at a visual diff. Cite current facts for contradiction checks. Give follow-up requests the context needed to account for the GM's intervening edits.

**Try visually.** Request a suggestion from the draft, open another proposed edit from the list, compare the before and after text, and handle an edit conflict.

**Done when** the GM can refine, accept, or decline a proposed edit, jump to its evidence, and see an overlapping edit conflict before application. Writing and navigation continue when Codex is unavailable.

### 4. Prep and run a session offline

Use the linked notes, styled references, and Codex review from the earlier milestones. Turn a real loose end into a runnable situation. Select and order notes or sections for a PDF with the app's built-in layouts. At the table, open prepared material, find the relevant note quickly, and capture what happened in session notes.

**Try visually.** Assemble a packet, check the print preview and a real printout, and run a scene with both the packet and the app. Exercise manual lookup and note-taking with the network disconnected.

**Done when** the GM can prepare and print a legible packet, use it on its own, and look up or edit the relevant notes offline during play.

### 5. Carry play into the next prep

Use the shared Markdown workspace and Codex review from milestones 1 and 3. Paste or attach an externally produced transcript and choose which players and characters attended. Preserve supplied speaker labels and timestamps. Let the GM map a label to an attendee and correct uncertain attribution. Ask Codex for an editable recap and proposed updates grounded in the transcript or session notes.

**Try visually.** Open a proposed world change, inspect its evidence, edit the proposal, and approve it from the same diff workflow used for prep.

**Done when** one approved change updates the relevant world or campaign note, preserves a link to the evidence and a record of what changed, and is recognized by the next prep check. Confirm this after the real session from milestone 4.

## Wayfinder handoff

Chart toward a buildable MVP spec. Keep the five milestones as outcomes and use questions like these for the decision tickets. Start with the shared Markdown contract and editor trial. Use the same small campaign sample for the first visual reviews.

| Decision question | Wayfinder type | Evidence or dependency |
| --- | --- | --- |
| What must a portable note, link, and rich reference preserve across source editing, renames, and use outside the app? | Grilling | A real NPC and draft from the existing Mothership campaign |
| Which standalone macOS editor approach meets the writing and keyboard expectations with the agreed Markdown source? | Prototype | Portable note and link contract, a tldraw editor flow, and real writing feedback |
| What information belongs in the compact NPC reference, full sheet, and printed reference? | Prototype | The same NPC source and the shared visual language |
| Which Codex interface can return anchored proposals with enough evidence and revision information for a safe review? | Research | Existing Codex integration findings and the editor's note identifiers |
| What should a GM see when stepping through inline suggestions, multi-file diffs, and stale edits? | Prototype | The writing prototype and a representative change against two linked notes |

The detailed packet selection flow and the recap-to-campaign update flow can be specified against the editor and review prototypes. Fieldnotes at commit `fa70b45` provides native PDF feasibility evidence. The earlier discovery map and Codex driver research provide context for follow-up decisions. [Map the GM campaign companion](https://github.com/JohannesKlauss/prep-vibe/issues/3) · [How can Codex and Pi drive the AI companion?](https://github.com/JohannesKlauss/prep-vibe/issues/17)

## Backlog

- Passage-linked open questions alongside prep text.
- Built-in recording and transcription, automatic speaker recognition, and live surfacing of campaign notes. Preserve the bilingual table and speaker-attribution findings for that work. [Local transcription for physical GM sessions](research/session-transcription-options.md)
- Broader system support, including Cyberpunk RED stat blocks, as the shared campaign model is exercised beyond the first Mothership workflow.
