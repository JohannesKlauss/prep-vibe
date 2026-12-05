---
name: prototype
description: Build and review an interactive prototype in Paradev Pages. Use Prep Vibe’s shared app preview for feature design and attach the approved prototype to its GitHub issue.
---

# Prototype

A prototype answers a specific question through an interaction people can try on a Paradev Page.

## Pick a branch

Identify the question from the request and surrounding code:

- **Does this logic or state model feel right?** Read [LOGIC.md](LOGIC.md) for a state-driven prototype with free play and guided scenarios.
- **How should this feature look or feel in Prep Vibe?** Read [UI.md](UI.md) for the shared app preview, review revisions, and issue handoff.

If the question is genuinely ambiguous, ask when necessary. Otherwise, use the surrounding context and mention any relevant assumption when sharing the Page.

## Build and publish in Paradev Pages

Follow the `paradev-page` skill for publishing, versioning, and pinned comments. For app UI, publish the directory produced by the shared preview build in [UI.md](UI.md). For standalone logic studies, use self-contained HTML with inline CSS, JavaScript, and fixtures.

Exercise the interactions locally, then publish with `paradev pages publish <path>` or the Paradev `pages_publish` tool. Verify the interactions on the published Page and share its link for review. Keep the source at the same workspace path so revisions create versions of the same Page. When publishing from a different path or workspace, use `--page <id>` with the CLI or `pageId` with the tool.

## Shared rules

1. Label the prototype in Page metadata and keep it focused on the question.
2. Make it easy for a non-developer to explore. Use domain language and show the relevant state as it changes.
3. Keep state in memory unless persistence is the subject of the question. Stub real mutations.
4. Favor learning quickly over production hardening. Do not add tests or abstractions solely for throwaway work.
5. Record the question, Page link, reviewed version, and the user’s verdict. For feature design, complete the issue handoff in [UI.md](UI.md) once the user approves the prototype.
