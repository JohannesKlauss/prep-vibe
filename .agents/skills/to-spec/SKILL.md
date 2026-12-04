---
name: to-spec
description: "Turn the current conversation into a spec and publish it to the project issue tracker: no interview, just synthesis of what you've already discussed."
disable-model-invocation: true
---

This skill takes the current conversation context and codebase understanding and produces a spec. Do NOT interview the user; just synthesize what you already know.

The issue tracker and triage label vocabulary should have been provided to you. If not, tell the user to run `/setup-matt-pocock-skills`.

## Process

1. Explore the repo to understand the current state of the codebase, if you haven't already. Use the project's domain glossary vocabulary throughout the spec, and respect any ADRs in the area you're touching.

2. Sketch out the seams at which you're going to test the feature. Existing seams should be preferred to new ones. Use the highest seam possible. If new seams are needed, propose them at the highest point you can. The fewer seams across the codebase, the better - the ideal number is one.

Check with the user that these seams match their expectations.

3. Write the spec using the template below, then publish it to the project issue tracker. For a planning spec that will be split into tickets, capture the agreed shared contracts, invariants, and effect ownership in Implementation Decisions so `/to-tickets` can carry them into each affected slice. If the spec is itself a code issue, put the concrete design in its body under `Design vN`. Record any unresolved design decisions in the issue.

4. On GitHub, publish a code issue with `needs-design` if its design is missing or the current `Design vN` still needs the owner's approval. Remove `needs-design` once the owner approves the current design in a comment on the issue. Apply `ready-for-agent` only when this approval is recorded and all blockers are resolved. Keep the design, approval, and implementation handoff on that issue. Link to fixed revisions of referenced design documents.

   If approved behavior, interfaces, invariants, effects, recovery, or acceptance criteria need to change, explain the change on the issue, update the version, and pause the affected work until the owner approves the new revision. On GitHub, add `needs-design` and remove `ready-for-agent` if present while the new revision awaits approval. Planning-only specs use the normal `ready-for-agent` label. [Approved workflow](https://github.com/JohannesKlauss/prep-vibe/issues/41#issuecomment-7381801811)

<spec-template>

## Problem Statement

The problem that the user is facing, from the user's perspective.

## Solution

The solution to the problem, from the user's perspective.

## User Stories

A LONG, numbered list of user stories. Each user story should be in the format of:

1. As an <actor>, I want a <feature>, so that <benefit>

<user-story-example>
1. As a mobile bank customer, I want to see balance on my accounts, so that I can make better informed decisions about my spending
</user-story-example>

This list of user stories should be extremely extensive and cover all aspects of the feature.

## Implementation Decisions

A list of implementation decisions that were made. This can include:

- The modules that will be built/modified
- The interfaces of those modules that will be modified
- Technical clarifications from the developer
- Architectural decisions
- Schema changes
- API contracts
- Specific interactions

Keep file paths and implementation snippets out of the spec. Include concise prototype excerpts when they express an agreed state machine, reducer, schema, or type shape more precisely than prose, and identify them as coming from the prototype.

## Design vN

Include this section when the spec itself is a code issue. Start at `Design v1` and scale the detail to the change. State the intended behavior, scope, and blockers in the issue.

- **Domain and type design.** Inline concrete TypeScript or Rust types and function signatures, including internal functions that matter to composition. Show where external input is validated, which invariants hold, and how absence and recoverable failure are represented. Show both sides of any changed TypeScript–Rust IPC contract. Follow the [approved domain and effects design](https://github.com/JohannesKlauss/prep-vibe/issues/45#issuecomment-7383233350) where applicable.
- **Architecture and effects.** Use a Mermaid flow with the proposed function names to show how pure decisions and effectful workflows compose, where effects happen, and which failure paths change the outcome. State who owns persistence and recovery where applicable. If there is no meaningful function flow, explain briefly.

## Testing Decisions

A list of testing decisions that were made. Include:

- A description of what makes a good test (only test external behavior, not implementation details)
- Which modules will be tested
- Prior art for the tests (i.e. similar types of tests in the codebase)
- For a code issue, list the acceptance criteria and an observable verification method for each. Use automated tests through normal application operations where they can prove the behavior and a recorded walkthrough where installed-app behavior needs checking.

## Out of Scope

A description of the things that are out of scope for this spec.

## Further Notes

Any further notes about the feature.

</spec-template>
