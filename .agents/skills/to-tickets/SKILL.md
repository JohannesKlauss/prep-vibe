---
name: to-tickets
description: Break a plan, spec, or the current conversation into a set of tracer-bullet tickets, each declaring its blocking edges, published to the configured tracker (edges as text in one file per ticket locally, or native blocking links on a real tracker).
disable-model-invocation: true
---

# To Tickets

Break a plan, spec, or conversation into a set of **tickets**: tracer-bullet vertical slices, each declaring the tickets that **block** it.

The issue tracker and triage label vocabulary should have been provided to you. If not, tell the user to run `/setup-matt-pocock-skills`.

## Process

### 1. Gather context

Work from whatever is already in the conversation context. If the user passes a reference (a spec path, an issue number or URL) as an argument, fetch it and read its full body and comments.

### 2. Explore the codebase (optional)

If you have not already explored the codebase, do so to understand the current state of the code. Ticket titles and descriptions should use the project's domain glossary vocabulary, and respect ADRs in the area you're touching.

Look for opportunities to prefactor the code to make the implementation easier. "Make the change easy, then make the easy change."

### 3. Draft vertical slices

Break the work into **tracer bullet** tickets.

<vertical-slice-rules>

- Each slice cuts a narrow but COMPLETE path through every layer (schema, API, UI, tests): vertical, NOT a horizontal slice of one layer
- A completed slice is demoable or verifiable on its own
- Each slice is sized to fit in a single fresh context window
- Any prefactoring should be done first

</vertical-slice-rules>

Give each ticket its **blocking edges**: the other tickets that must complete before its implementation can start.

Keep design and implementation as phases of the same code ticket. Carry over the shared decisions that apply to the slice and put its concrete design in the ticket body under `Design vN`, starting at `Design v1`. Scale the detail to the slice. Record unresolved design decisions and link to fixed revisions of referenced design documents.

- **Domain and type design.** Inline concrete TypeScript or Rust types and function signatures, including internal functions that matter to composition. Show where external input is validated, which invariants hold, and how absence and recoverable failure are represented. Show both sides of any changed TypeScript–Rust IPC contract. Follow the [approved domain and effects design](https://github.com/JohannesKlauss/prep-vibe/issues/45#issuecomment-7383233350) where applicable.
- **Architecture and effects.** Use a Mermaid flow with the proposed function names to show how pure decisions and effectful workflows compose, where effects happen, and which failure paths change the outcome. State who owns persistence and recovery where applicable. If there is no meaningful function flow, explain briefly.
- **Acceptance evidence.** Give each criterion an observable verification method. Use automated tests through normal application operations where they can prove the behavior and a recorded walkthrough where installed-app behavior needs checking.

**Wide refactors are the exception to vertical slicing.** A **wide refactor** is one mechanical change (rename a column, retype a shared symbol) whose **blast radius** fans across the whole codebase, so a single edit breaks thousands of call sites at once and no vertical slice can land green. Don't force it into a tracer bullet; sequence it as **expand–contract**. First expand: add the new form beside the old so nothing breaks. Then migrate the call sites over in batches sized by blast radius (per package, per directory), each batch its own ticket blocked by the expand, keeping CI green batch to batch because the old form still exists. Finally contract: delete the old form once no caller remains, in a ticket blocked by every migrate batch. When even the batches can't stay green alone, keep the sequence but let them share an integration branch that all block a final integrate-and-verify ticket; green is promised only there.

### 4. Quiz the user

Present the proposed breakdown as a numbered list. For each ticket, show:

- **Title**: short descriptive name
- **Blocked by**: which other tickets (if any) must complete first
- **What it delivers**: the end-to-end behaviour this ticket makes work
- **Design** for a code ticket, summarizing the main contracts, function flow, and any unresolved decisions

Ask the user:

- Does the granularity feel right? (too coarse / too fine)
- Are the blocking edges correct: does each ticket only depend on tickets that genuinely gate it?
- Should any tickets be merged or split further?

Iterate until the user approves the breakdown.

### 5. Publish the tickets to the configured tracker

Publish the agreed breakdown to the tracker configured by `/setup-matt-pocock-skills`.

- **Local files** → write one file per ticket under `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01` in dependency order (blockers first). Each file's "Blocked by" lists the numbers/titles it depends on. Use the per-ticket file template below: one ticket per file, never a single combined file.
- **A real issue tracker (GitHub, Linear, …)** → publish one issue per ticket in dependency order (blockers first) so each ticket's blocking edges can reference real identifiers. Use the platform's native blocking relationship where it has one; otherwise set each ticket's "Blocked by" to the blocking issues. If the source was an existing issue, make each ticket its sub-issue (tracker doc's operation).

For a code ticket, record the owner's approval of the current `Design vN` in a comment on the same issue, or in the ticket file for a local tracker. Approval of the breakdown covers the slices and their dependencies. On GitHub, publish the ticket with `needs-design` if its design is missing or the current revision still needs the owner's approval. Remove `needs-design` once the owner approves the current design. Apply `ready-for-agent` only when the ticket has matching design approval and all blockers are resolved.

If approved behavior, interfaces, invariants, effects, recovery, or acceptance criteria need to change, explain the change on the ticket, update the version, and pause the affected work until the owner approves the new revision. On GitHub, add `needs-design` and remove `ready-for-agent` if present while the new revision awaits approval. Use the normal `ready-for-agent` label for non-code tickets unless instructed otherwise. [Approved workflow](https://github.com/JohannesKlauss/prep-vibe/issues/41#issuecomment-7381801811)

Work the **frontier** of tickets with resolved blockers and, for code tickets, an approved current design.

Do NOT close or modify any parent issue.

<local-ticket-template>

# <NN>: <Ticket title>

**What to build:** the end-to-end behaviour this ticket makes work, from the user's perspective, not a layer-by-layer implementation list.

**Blocked by:** the numbers/titles of the tickets that gate this one, or "None".

**Status:** Current readiness, using the approval and blocker requirements above.

## Design vN

For code tickets, include the concrete type design and architecture flow described above.

## Acceptance criteria

- [ ] Acceptance criterion and its verification method

</local-ticket-template>

<issue-template>

## Parent (optional)

The parent issue's title followed by its reference on the tracker.

## What to build

The end-to-end behaviour this ticket makes work, from the user's perspective, not layer-by-layer implementation.

## Design vN

For code tickets, include the concrete type design and architecture flow described above.

## Acceptance criteria

- [ ] Acceptance criterion and its verification method

## Blocked by

- A reference to each blocking ticket, or "None". Omit this section when blockers were set as native edges.

</issue-template>

In either form, keep file paths and implementation snippets out of the ticket. Include concise prototype excerpts when they express an agreed state machine, reducer, schema, or type shape more precisely than prose, and identify them as coming from the prototype.
