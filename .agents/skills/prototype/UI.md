# Prep Vibe UI prototype

## Start from the app

1. Read the feature issue when one is available. Identify the interaction to explore and what the GM should be able to do. Follow `$impeccable` for design, starting with `.agents/skills/impeccable/scripts/impeccable context --target docs/design/preview/index.html`. Use the root `PRODUCT.md`, `DESIGN.md`, and the preview’s surface brief.
2. Open the [shared preview](../../../docs/design/preview/README.md) with `pnpm design:dev`. It renders the production writing screen, app styles, and synthetic Glass Station campaign inside the frame derived from the native window. Add the feature to the relevant component in the prototype worktree. Keep the existing app regions around it.
3. Use the same starting fixture across iterations. Try the main interaction and a relevant edge case, such as a long note title, a compact window, or a full tab strip. When testing alternatives, vary the feature through Page versions. Leave the feature title, version labels, and review controls in Paradev’s interface. The Page document shows only Prep Vibe.

## Review one Page per feature

Build the preview into a stable directory named for the feature issue. For issue 42, run:

```sh
pnpm design:build --outDir dist/issue-42
paradev pages publish docs/design/preview/dist/issue-42 --title "#42 · Feature name" --label "First review"
```

Share the Page link with the user and retain its Page ID. On feedback, reproduce the requested state, edit the source, verify the interaction, and publish to the same Page with `--page <id>` and a short version label. For a substantive visual correction, compare the same viewport, fixture, and focus state before and after the edit. Reply to and resolve pinned comments through the `paradev-page` workflow.

## Hand off on approval

After the user approves, add a comment to the feature’s GitHub issue using the [repo’s issue workflow](../../../docs/agents/issue-tracker.md). Include the approved Page version and one or two steps the implementer can follow to reproduce the interaction. Use the signed-in Page URL with `?v=<version>` for the exact revision and name that version in the comment. Verify the link against Page history. If the implementer cannot access the Page, preserve the runnable source and fixtures on an accessible Git branch and link to the specific commit with the preview command. The implementation uses the approved interaction and its relevant states as the design reference.

When the Page link works for the implementer, the issue comment completes the handoff. Leave the prototype edits uncommitted in the worktree.
