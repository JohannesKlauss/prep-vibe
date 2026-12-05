---
name: prototype
description: Build and publish a throwaway interactive prototype in Paradev Pages to explore a state model, logic, or UI design question.
---

# Prototype

A prototype answers a specific question through an interaction people can try on a Paradev Page.

## Pick a branch

Identify the question from the request and surrounding code:

- **Does this logic or state model feel right?** Read [LOGIC.md](LOGIC.md) for a state-driven prototype with free play and guided scenarios.
- **What should this look like?** Read [UI.md](UI.md) for distinct UI alternatives that can be compared in context.

If the question is genuinely ambiguous, ask when necessary. Otherwise, use the surrounding context and state your assumption in the prototype.

## Build and publish in Paradev Pages

Follow the `paradev-page` skill for publishing, versioning, and pinned comments. Build the prototype as a self-contained HTML file inside the workspace. Use inline CSS and JavaScript with representative data so interactions work under the Pages content policy without network requests or a server. Use existing code, screenshots, and design conventions as context when useful.

Exercise the interactions locally, then publish with `paradev pages publish <path>` or the Paradev `pages_publish` tool. Verify the interactions on the published Page and share its link for review. Keep the source at the same workspace path so revisions create versions of the same Page. When publishing from a different path or workspace, use `--page <id>` with the CLI or `pageId` with the tool.

## Shared rules

1. Mark the work clearly as a prototype and keep it focused on the question.
2. Make it easy for a non-developer to explore. Use domain language and show the relevant state as it changes.
3. Keep state in memory unless persistence is the subject of the question. Stub real mutations.
4. Favor learning quickly over production hardening. Do not add tests or abstractions solely for throwaway work.
5. Record the question, the Page link and reviewed version, and the user's verdict. When implementation is requested, fold the validated decision into production code. Preserve the prototype source on a throwaway branch and link it from the implementation issue when appropriate.
