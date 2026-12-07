## Agent skills

### Issue tracker

Issues and specs are tracked as GitHub issues in `JohannesKlauss/prep-vibe` using the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Triage uses the canonical labels `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, and `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Domain documentation uses a single-context layout: root `GLOSSARY.md` and `docs/adr/`. See `docs/agents/domain.md`.

## Code Health

Use the CodeScene CodeHealth MCP server for Code Health reviews. Use `code_health_review` for individual files and `analyze_change_set` to check a branch for regressions against its base. Pass paths from the current worktree.

Before committing, `pnpm check:svelte-health` checks staged Svelte components with rsvelte and CodeScene. CodeScene does not analyze `.svelte` directly: the command reviews temporary JavaScript/TypeScript views containing only one script block, with positions preserved. Reported paths and lines refer to the original component; findings without a line apply to the script as a whole. Stage fixes before rerunning the check.

The same check limits each component to 500 physical lines and seven `$state` or `$state.raw` calls in its instance script. Split responsibilities by ownership and keep state behind cohesive, substitutable interfaces.

## Native macOS validation

Run `pnpm check:native:all` for the full check and `pnpm test:native` for the WKWebView suite. Both use the shared `prep-vibe-native` Tart VM from the current worktree. Use `pnpm native:vm app` to validate the bundled app and `pnpm native:vm screenshot` or `pnpm native:vm record 10` in a second terminal in the same worktree. Use the VM for app launches so native windows and input stay on the guest desktop. See [the VM workflow](docs/agents/native-vm.md).
