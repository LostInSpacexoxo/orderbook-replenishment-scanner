# Replenishment scanner v0.1.0

## Goal
Measure observed L2 depletion and subsequent reloads near the touch using public trades and consecutive snapshots from the ten requested Siebly SDKs. Provide an ESM library and CLI.

## Decisions
- Normalize venue symbols, market types, timestamps, aggressor sides and quantities into base units. Treat USD and dollar stablecoins as USD proxies. Match trades once per interval, side and price, cap consumption at observed loss, and credit later increases against outstanding consumption. Document sampling limits and the score.
- Rank venues with evidence of consumption. Report unavailable venues separately. Support finite watch runs and machine-readable output.
- Build passive plans from measured reloads, dry by default. Require explicit live intent, venue credentials, exchange precision and post-only semantics. Fail closed where unsupported. Cap aggregate planned quote size at $100 and count at three. Preserve SDK defaults and disclose Hyperliquid costs.
- Keep production endpoints out of offline verification. Gate the separate public smoke suite explicitly.

## Acceptance criteria
All ten adapters read public L2 and trades via SDKs. Results include per-side and per-level metrics and cross-venue ranking. CLI supports scan, watch, plan, exchanges and offline help. Strict Node 20+ ESM package installs from its tarball. Documentation covers usage, attribution, assumptions and risks.

## Test plan
Exercise math, boundary cases, adapters, CLI, formats and planner guards offline. Inspect mocked signed requests from every SDK. Run lint, typecheck, build, offline tests, negative live gate and package verification. Leave real public calls for an explicitly authorized live run.
