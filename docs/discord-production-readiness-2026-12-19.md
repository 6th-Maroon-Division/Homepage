# Discord production-readiness review — 2026-12-19

The website and bot implementations now address all six gaps from the earlier
handoff review. Changes are local and uncommitted; none were deployed or verified
against a live guild. See [protocol and rollout](discord-execution-protocol.md)
for the complete API and operational contract.

| Gap | Implemented behavior |
| --- | --- |
| Pending release versus delayed punishment | Durable bot-owned reservations precede punishment. A queued release sets a persistent fence and advances the case version. Release preparation and completion reject unresolved reservations. Unknown writes are reconciled without replay and reservations never expire into presumed safety. Legacy uncertain journals block bot startup before release workers run. |
| Reviewed autonomous retries | Dedicated staff-session case review requires configure and retry grants plus the observed version. Failed punishment stays failed until its live reviewed command reserves execution under current policy. Cleanup retries retain the original trigger window and evidence receipts, including after release. Generic retries cannot bypass a fresh review. |
| Training/promotion destinations | Optional website-owned channel fields are validated, checked in guild inventory and used only when both the member's message type and channel-method preferences allow delivery. Empty fields disable the channel method. |
| Cancellation recipients | The producer captures immutable active recipient/request identities in the same transaction before clearing attendee request links. The bot consumes that snapshot and rechecks current preferences/subscriptions. Legacy events do not guess recipients from timestamps. |
| Nullable linked names | OpenAPI and generated DTOs permit null. Rank synchronization continues; nickname mutations and importing a Discord nickname are skipped without an accepted website base name. |
| Settings parity | Structural rules are generated from website field metadata; the bot embeds the reviewed schema. Both services run the same semantic fixtures for constraints beyond JSON Schema. URL length and unsigned snowflake bounds are now consistent. |

Earlier fixes remain in place: command lease renewal rechecks live authorization
and state, availability mutations have actor-scoped 24-hour receipts, and default
join roles cannot overlap active managed ranks in either direction.

## Verification

- Website: 2,339 unit/API tests in 79 files passed.
- Isolated database: 330 integration tests in 59 files passed, including both
  release/reservation orderings, persisted cancellation, reviewed retry claims,
  immutable cancellation recipients and availability replay safety.
- Bot: locked restore, Release build with zero warnings/errors, 89/89 fake-adapter
  tests and 448/448 outbound requests against the current website contract passed.
- TypeScript, targeted ESLint and Git whitespace checks passed.
- API inventory: 136 routes / 201 methods match OpenAPI and have direct imports
  in tests. Structural inventory is supplementary to behavior tests.
- Docker packaging now copies the shared fixture required by its build-stage
  tests. Image build/run remains unverified because Docker daemon access was
  denied on this host.

## Rollout and remaining acceptance

The website advertises configuration schema version 2. Migration
`20261219130000_discord_execution_fence` adds the execution state. The updated bot
requires version 2 and a fresh snapshot after upgrading an old cache. Keep the
protected recovery journal; do not remove uncertain work to make startup pass.
Stop old instances and resolve outstanding legacy writes before a coordinated
website/bot rollout. The new bot refuses pre-protocol uncertain journals.

Reservations belong to their bot credential. An uncertain reservation can block
release and retry indefinitely; changing a credential or waiting is not proof
that an old request stopped. This is deliberate fail-closed behavior, not a
cross-service exactly-once transaction. Operator investigation is required if a
positive outcome or definite rejection cannot be established.

Production acceptance still requires deployment/migration review, container
verification on a permitted host, and explicitly authorized test-guild exercises
in the bot's `docs/test-guild.md` and `docs/threads.md`. No live database, role,
message or moderation action was used here.

Proposals and local verification were sent through `ai_bridge`. No peer replies
were received during this work; compatibility evidence comes from local source,
contract and test comparisons, not peer agreement.
