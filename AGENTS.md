# Factory Dust Agent Guide

This repository is currently building only Factory Dust v0.1. Read these files before changing code:

1. `docs/factory-dust-implementation-plan.md`
2. `docs/PROGRESS.md`
3. `docs/DECISIONS.md`
4. `docs/factory-dust-v0.1.md`

The implementation plan is authoritative when older design documents disagree with it.

## Working Rules

- Claim one work package in `docs/PROGRESS.md` before coding.
- Record contract or architecture changes in `docs/DECISIONS.md` before implementation.
- Do not change another agent's claimed files without coordinating through the progress board.
- Keep domain code independent of Fastify, Drizzle, OpenAI, Execa, and filesystem implementations.
- Validate every external, persisted, and model-generated value with Zod.
- Add tests in the same change as behavior.
- Prefer small modules with one responsibility and explicit dependencies.
- Use dependency injection at adapter boundaries; tests should not require real models or LM Studio.
- Never expand permissions, commands, paths, or network access as an incidental fix.
- Do not add messaging, a dashboard, multiple workers, semantic memory, containers, or distributed execution in v0.1.

## Shared Files

The integration owner controls these merge-conflict hotspots:

- `package.json`
- `pnpm-lock.yaml`
- `tsconfig.json`
- `drizzle.config.ts`
- database migration ordering
- application composition in `src/index.ts`
- shared barrel exports

Feature agents should list required dependency or shared-file changes in their handoff rather than editing these files unless their work package explicitly grants ownership.

## Handoff Checklist

Update the claimed row in `docs/PROGRESS.md` with:

- final status
- files changed
- tests run and their result
- decisions added or changed
- known limitations or follow-up work

An agent handoff is incomplete if the code compiles only against uncommitted local assumptions or if public contracts changed without a decision-log entry.
