# Prep Vibe for Paradev Pages

Run the shared app preview from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm design:dev
```

The preview loads the production writing screen and design tokens, with two open notes from the synthetic Glass Station campaign. Reloading returns to this starting state. Make the feature changes in the relevant app components on the prototype worktree. Keep the surrounding app visible while trying the new behavior.

`macos-window-controls.png` captures the controls from the supplied Prep Vibe window screenshot on macOS, at 2× scale. The controls are visual in the browser. Refresh the shared asset and its placement if the native title bar changes. [Window configuration](../../../src-tauri/tauri.conf.json) · [Design system](../../../DESIGN.md)

Build and publish a directory for the feature issue:

```sh
pnpm design:build --outDir dist/issue-42
paradev pages publish docs/design/preview/dist/issue-42 --title "#42 · Feature name" --label "First review"
```

Keep the Page ID and publish revisions to the same Page so reviewers can pin comments and compare versions. Record the approved version in the issue when that handoff is in scope. [Paradev Pages review workflow](https://docs.paradev.com/pages)
