# Map the GM campaign companion

> This is the local snapshot. Continue in the [canonical Wayfinder map on GitHub](https://github.com/JohannesKlauss/prep-vibe/issues/3).

Label: wayfinder:map

## Destination

A full product and engineering spec for a local-first, Markdown-native GM companion that supports Cyberpunk RED and Mothership at a physical table. The spec covers worldbuilding, prep, live play, and post-session continuity, and is complete enough to choose a first release afterward.

## Notes

- One GM operates the tool at a physical table. Players receive printable output.
- The GM wants fast native Markdown editing, a quiet interface, linked templates for items, NPCs, factions, locations, planets and campaign status, and printable PDF notes.
- The GM owns local Markdown and can access it offline. Codex and Pi running on the GM’s machine are candidate AI drivers. Offline inference and provider access remain open decisions.
- The AI companion should help develop scenarios and items, connect loose ends, flag prep that contradicts facts the GM has already established, and propose world updates based on actual play.
- Live session recording and transcription, relevant note retrieval, and optional hooks or random-table prompts belong in the full product exploration.
- Obsidian, a standalone app, and a plugin with a companion process are candidates. Decide using real workflow and feasibility evidence.
- Use Domain Modeling when resolving shared terms, Grilling for GM decisions, Prototype for workflows the GM needs to try, and Research for external evidence.
- The local Markdown tracker stores child tickets in `issues/`.

## Decisions so far

- [What can an Obsidian plugin reliably support?](issues/04-obsidian-capabilities.md) — Public APIs cover notes and live reference. Recording and PDF are the host tests.
- [What is feasible for transcription at a physical table?](issues/05-live-transcription.md) — Several engines produce rolling drafts. Table readiness still needs a benchmark.
- [How can Codex and Pi drive the AI companion?](issues/14-agent-drivers.md) — Both can run as local drivers. Inference location and access guarantees depend on the integration.

## Not yet specified

- How a GM might exchange or reuse world material across campaigns depends on the identity and portability decisions.
- The exact shape of system extensions and shipped content depends on which rules and content the product needs to handle.
- The details of model setup, diagnostics, and storage migrations depend on which driver, offline, data and host constraints the spec adopts.

## Out of scope

- Player accounts, shared editing, and virtual tabletop play are outside the single-GM scope.
- Character and faction belief tracking. Fact-checking uses the GM’s established world facts.
- Building or distributing the product during this planning effort.
- Selecting or sequencing a first release before completing the full product spec.
