---
name: implement
description: "Implement a piece of work based on a spec or set of tickets."
disable-model-invocation: true
---

Implement the work described by the user in the spec or tickets.

Prep Vibe has one user working in one isolated campaign folder. Only Prep Vibe reads or writes its managed files. Use the pinned native mdsvex grammar for all Markdown, with Prep Vibe components for its custom blocks. Other Markdown dialects and interoperability are outside scope. Design for the actions this app can take, including its own drafts, saves, Undo and actual I/O failures. External editors, sync clients and other users are outside the product contract.

If the user passes a ticket reference, fetch it from the issue tracker and state its title before starting. If the reference is ambiguous, ask.

Call the Skill tool with "tdd" where possible, at pre-agreed seams.

Run typechecking regularly, single test files regularly, and the full test suite once at the end.

Once done, commit your work to the current branch.

Then call the Skill tool with "code-review" to review the work. Commit any fixes on top.

Follow the implementation and PR readiness instructions in `AGENTS.md` before pushing or reporting the work ready.
