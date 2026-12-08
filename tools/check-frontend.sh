#!/bin/sh
set -eu

pnpm exec vp check
sh test/release-gate.sh
pnpm check:lint-policy
pnpm check:native
pnpm exec svelte-check --tsconfig ./tsconfig.json
pnpm exec vitest run --project unit
pnpm exec vitest run --project storybook
