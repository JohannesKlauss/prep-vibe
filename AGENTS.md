## Local file ownership

Prep Vibe is a local app used by one person and is the sole writer for its managed files. Backlink cleanup runs without concurrent edits to the source notes, including edits from other Prep Vibe operations. Design file operations around these guarantees and handle the errors returned by the operations the app actually performs.

## Agent skills

### UI implementation

Before implementing or changing a UI component or interaction, check the [shadcn-svelte component catalog](https://www.shadcn-svelte.com/docs/components) for a suitable component. Reuse an existing Prep Vibe implementation when available. Otherwise, prefer a suitable shadcn-svelte component or its Bits UI primitives, styled with Prep Vibe’s existing tokens.

### UI prototypes

Start Prep Vibe UI prototypes from the [shared app preview](docs/design/preview/README.md). Use its production writing screen, design tokens, and Glass Station fixture for every variant. Add the proposed interaction in a prototype worktree. Build the first runnable draft with `pnpm design:build` and publish it to Paradev Pages for pinned feedback. Reuse that Page for revisions.

### Issue tracker

Issues and specs are tracked as GitHub issues in `JohannesKlauss/prep-vibe` using the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Triage uses the canonical labels `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, and `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Domain documentation uses a single-context layout: root `GLOSSARY.md` and `docs/adr/`. See `docs/agents/domain.md`.

## Functional architecture

When implementing or reviewing TypeScript domain behavior, follow functional architecture and design of pure domain core with side effects in the outer shell. Include it in the inputs for delegated implementation and Standards review. Start with the domain rule and its fast-check property, then compose the pure decisions into the workflow that performs the effects.

## Code Health

Use the CodeScene CodeHealth MCP server for Code Health reviews. Use `code_health_review` for individual files and `analyze_change_set` to check a branch for regressions against its base. Pass paths from the current worktree.

Use the CodeScene skill that matches the task:

- [Guiding refactoring with Code Health](.agents/skills/guiding-refactoring-with-code-health/SKILL.md) for small refactors guided by Code Health findings.
- [Prioritizing technical debt](.agents/skills/prioritizing-technical-debt/SKILL.md) for ranking project hotspots and deciding what to tackle first.
- [Safeguarding AI-generated code](.agents/skills/safeguarding-ai-generated-code/SKILL.md) before handing off, committing, or opening a PR with AI-modified code.

Before committing, `pnpm check:svelte-health` checks staged Svelte components with rsvelte and CodeScene. CodeScene does not analyze `.svelte` directly: the command reviews temporary JavaScript/TypeScript views containing only one script block, with positions preserved. Reported paths and lines refer to the original component; findings without a line apply to the script as a whole. Stage fixes before rerunning the check.

The same check limits each component to 500 physical lines and seven `$state` or `$state.raw` calls in its instance script. Split responsibilities by ownership and keep state behind cohesive, substitutable interfaces.

## Native macOS validation

Run `pnpm check:native:all` for the full check and `pnpm test:native` for the WKWebView suite. Both use the shared `prep-vibe-native` Tart VM from the current worktree. Use `pnpm native:vm app` to validate the bundled app and `pnpm native:vm screenshot` or `pnpm native:vm record 10` in a second terminal in the same worktree. Use the VM for app launches so native windows and input stay on the guest desktop. See [the VM workflow](docs/agents/native-vm.md).

## Implementation and PR readiness

At the start of implementation, fetch the target branch, verify the current worktree's pre-commit and pre-push hooks are executable, and check CodeScene access. Install dependencies and run `pnpm run prepare` if hooks are missing. Identify a meaningful failure case and exercise it at a public boundary.

Before the first push, refresh the target branch, resolve conflicts, and fix confirmed in-scope review findings. Run `pnpm check:frontend`, `pnpm check:native:all`, and CodeScene `analyze_change_set` against the current base from the candidate worktree. Inspect the returned `quality_gates` verdict and resolve failures. Re-run affected checks after changes. Treat failed or unavailable checks as unfinished and report the blocker. Carry these requirements into later requests to create a PR. An explicitly requested early draft may document unfinished checks and findings. Apply the same readiness checks before marking an integration draft ready.

Use the [deliver-pr skill](.agents/skills/deliver-pr/SKILL.md) when asked to take an issue through implementation, evidence, bot review, and owner-approved merge.
