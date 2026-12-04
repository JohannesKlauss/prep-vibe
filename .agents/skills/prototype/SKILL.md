---
name: prototype
description: Build a throwaway interactive prototype in OpenDesign to explore a state model, logic, or UI design question.
---

# Prototype

A prototype answers a specific question through an interaction people can try. Use the local OpenDesign app and its `open-design` MCP server to create and iterate on the design and runnable prototype.

## Pick a branch

Identify the question from the request and surrounding code:

- **Does this logic or state model feel right?** Read [LOGIC.md](LOGIC.md) for a state-driven prototype with free play and guided scenarios.
- **What should this look like?** Read [UI.md](UI.md) for distinct UI alternatives that can be compared in context.

If the question is genuinely ambiguous, ask when necessary; otherwise use the surrounding context and state your assumption in the prototype.

## Work in OpenDesign

Use the available `open-design:open-design-mode` skill for the local MCP setup, brief, execution, and delivery workflow. The app's MCP server is local; select the execution mode according to that skill and the user's request. Do not silently substitute a separate HTML file or application route for the OpenDesign deliverable. If OpenDesign or its MCP server is unavailable, follow the setup and recovery instructions in that skill and explain any blocker.

Provide OpenDesign with the question, relevant product context, and the branch-specific interaction requirements. Use existing code, screenshots, and design conventions as context when useful. Local scratch code or routes may support development and verification, but the reviewable prototype belongs in OpenDesign. Verify the resulting interaction and give the user the run's direct Preview or Studio link for review.

## Shared rules

1. Mark the work clearly as a prototype and keep it focused on the question.
2. Make it easy for a non-developer to explore; use domain language and show the relevant state as it changes.
3. Keep state in memory unless persistence is the subject of the question. Stub real mutations.
4. Favor learning quickly over production hardening. Do not add tests or abstractions solely for throwaway work.
5. Record the question, OpenDesign version or link, and user verdict when the question has been answered. When implementation is requested, fold the validated decision into production code; preserve any prototype source on a throwaway branch and point to it from the implementation issue when appropriate. Keep throwaway implementation out of the main branch.
