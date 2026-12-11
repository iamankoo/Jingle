# Contributing to Jingle Mingle

This guide restates the execution policy of [Phases.md](Phases.md) §3. When the two differ, Phases.md wins.

## Execution policy

1. Work on exactly one phase at a time. Do not start a later phase until the current one is completed and verified.
2. A checkbox is ticked only when its task is implemented, tested and documented, and its tests pass. Never mark incomplete work as completed.
3. Run the tests the phase specifies (unit, integration, negative, security, performance). Fix failures before declaring completion. A phase with failing or skipped required tests is not complete.
4. Update documentation in the same change as the implementation (Phases.md §5).
5. No unapproved architecture, technology-stack or database change. If one is needed, stop, record it as a proposed change or an OD item, and wait for owner approval.
6. No unnecessary dependency or service. Every new dependency is justified against [techstack.md](techstack.md).
7. Do not implement an unresolved product decision (an open OD item) by guessing.
8. Never commit or push unless the owner has authorized it for that session.
9. Git author and committer: `iamankoo <aniketraj00384@gmail.com>`. No AI or assistant co-author attribution in commits, pull requests or documentation.

## Standing rules from the architecture

- No external AI APIs. Camera enhancement and any future content processing run on the device or on owned servers.
- Soft preferences never become hard filters. Safety restrictions and blocks are never relaxed.
- Environment files and secrets are never committed. A change to environment variables updates `.env.example` in the same change (a unit test checks it).
- No permanent call or chat storage. No call, match, chat or signaling data in the outbox (DBD-59).
- EdgeFlow carries HTTP API traffic only. WebSocket goes directly to the Realtime Gateway. STUN, TURN and media stay outside EdgeFlow.
- Containers, PostgreSQL, Valkey and EdgeFlow run in GitHub Codespaces, not on local Docker Desktop.

## Code rules enforced by tooling

| Rule | Enforced by |
|---|---|
| A module calls lower layers only, through their `index.ts`; it names in SQL only the tables it owns | `npm run check:boundaries` (CI) |
| Strict TypeScript; no `any`-style escapes; type-only imports | `npm run typecheck`, `npm run lint` |
| Formatting | `npm run format:check` |
| Sensitive fields never reach logs | the redaction layer and its tests |
| Outbox payloads carry identifiers and codes only | the event catalogue's forbidden-field rule and per-type allow-lists |
| No secret in the repository | ignore rules (tested), `gitleaks` in CI |
| Dependencies without known vulnerabilities | `npm run audit:deps` (CI) |

## Before asking for review

```bash
npm run ci                # format, lint, types, boundaries, unit tests, build
npm run test:integration  # in a Codespace, with npm run dev:deps running
```

Then update `CHANGELOG.md`, the phase checklist in `Phases.md`, and `memory.md`.
