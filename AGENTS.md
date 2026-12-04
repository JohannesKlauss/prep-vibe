## Agent skills

### Issue tracker

Issues and specs are tracked as GitHub issues in `JohannesKlauss/prep-vibe` using the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Triage uses the canonical labels `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, and `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Domain documentation uses a single-context layout: root `GLOSSARY.md` and `docs/adr/`. See `docs/agents/domain.md`.

## Code Health

Use the CodeScene CodeHealth MCP server for Code Health reviews. Use `code_health_review` for individual files and `analyze_change_set` to check a branch for regressions against its base. Pass paths from the current worktree.
