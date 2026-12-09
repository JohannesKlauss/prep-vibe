# Product

<!-- impeccable:product-schema 1 -->

## Platform

macOS

Prep Vibe is a standalone native Mac app. The interaction prototype can run in a desktop browser for review. The production stack is tracked in [issue #29](https://github.com/JohannesKlauss/prep-vibe/issues/29).

## Users

The GM is the only user for the first iteration. The first milestone serves their Mothership scene drafting, including looking up, creating, and linking campaign notes without losing their place.

## Product purpose

Prep Vibe is a local workspace for writing and using a linked campaign. The first milestone succeeds when the GM can open an existing folder, draft a scene, move between related notes with the keyboard, return to the exact writing position, and reopen the same files in Prep Vibe.

## Operating context

The campaign folder contains Prep Vibe’s PFM notes and is the source of truth. Prep Vibe is the sole writer for its managed files. The GM writes in a continuous formatted canvas, can switch to full Markdown source, and navigates the folder through a notes rail or quick lookup. Session notes contain scene prep. Linked NPC and Location notes hold reusable material.

## Capabilities and constraints

- Writing, lookup, linking, and reopening work offline.
- Every managed Markdown file uses the pinned native mdsvex grammar. The editor and reader resolve relative Markdown links against the campaign, and structural edits use the same interpretation.
- Note templates create editable Markdown for NPC, Location, and General notes.
- Autosave retains edits for retry if a write fails. A conflicting external edit requires a choice between the two versions.
- The first milestone covers writing, linking, and contextual previews. System-aware sheets, Codex assistance, printing, and post-session workflows are later milestones.

## Brand commitments

Prep Vibe should feel like a native power-user app. Use few persistent buttons, put frequent actions within keyboard reach, and reveal additional controls and linked context when they apply. Open straight into work and show the currently available shortcuts in a small footer.

The GM can customize color and reading typography per campaign. The default pairs charcoal surfaces with a faint violet accent. Campaign prose and app appearance are independent.

## Evidence on hand

- The GM chose the inline editor, caret-anchored picker, and exact keyboard return in the [editor trial](https://github.com/JohannesKlauss/prep-vibe/issues/24#issuecomment-7314907671).
- The GM chose writing a new scene and creating linked notes without leaving the draft as the primary design walkthrough.
- The design and prototype use the synthetic Mothership scene from that trial. Real campaign material stays local.
- [Milestone specification](https://github.com/JohannesKlauss/prep-vibe/issues/26)
- [Product vision](https://github.com/JohannesKlauss/prep-vibe/issues/21)

## Product principles

- Keep the draft and the writing position stable as the GM moves through a campaign.
- Make the keyboard path fast and give commands a discoverable home in the Mac menu bar.
- Preserve the GM's files, including Markdown authored in other editors.
- Surface choices and recovery actions at the moment they matter.
