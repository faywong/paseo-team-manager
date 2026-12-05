# Paseo Team Manager

Paseo Team Manager is a Paseo plugin (`>=0.17.1`) that equips top-level project conversations with a configurable Commander role and a reusable team roster. It supports Paseo desktop, web, iOS, and Android clients, including light and dark themes and English and Simplified Chinese interfaces.

## Features

- **Automatic Commander instructions**: New top-level sessions receive structured project coordination instructions, workspace context, active member presets, and ready-to-copy `create_agent` parameters.
- **Direct-edit boundary**: The default Commander policy forbids direct changes to project business source files. The Commander researches, plans, delegates, reviews diffs, validates tests, and reports results.
- **Live roster and sync plans**: `team_get_roster` shows each role's model pool, dispatch capacity, and drift for the Commander's live children, including those in other worktrees.
- **Native Paseo collaboration**: The Commander uses Paseo's native `create_agent` and `send_agent_prompt` tools, with `notifyOnFinish` to preserve completion wakeups and the native Subagents track.
- **Role isolation and configuration fallback**: Role labels and metadata receive member-specific defaults for model, mode, thinking level, and provider options. Child sessions receive only their role instructions and do not receive Commander instructions.
- **Cross-platform controls**: A sidebar entry, settings screen, live host provider and model catalog, Composer team selector, `/team` shortcuts, and a `⌘K` Command Center entry provide configuration and status access.
- **Workspace policy**: Global settings, workspace or directory overrides, per-session metadata, and excluded directories determine whether team coordination applies.

Completion callbacks flow one way. The Commander dispatches with `notifyOnFinish: true`, and Paseo delivers the subagent's final report when its turn ends. If a subagent needs to send progress, a blocker, or a question to the Commander through `send_agent_prompt`, it must pass `notifyOnFinish: false`. Acknowledgements and closing messages without a new task end the exchange.

## Default team

The default full-stack preset has three Core roles (常驻): Backend, Frontend, and Advisor. Reviewer, QA, and Explorer are On-demand roles (按需), available when a task or user calls for them.

| Role | Provider and model | Thinking | Mode | Parallel limit |
| --- | --- | --- | --- | --- |
| Backend | `auto` host-adaptive | host-adaptive | Inherited | 2 |
| Frontend | `auto` host-adaptive | host-adaptive | Inherited | 2 |
| Advisor | `antigravity/gemini-4-carbon`, then `codex/auto/gpt-6.2-astra` when available | `high`, then `xhigh` on Astra | Inherited | 2 |
| Reviewer | `auto` host-adaptive | host-adaptive | Inherited | 2 |
| QA | `auto` host-adaptive | host-adaptive | Inherited | 1 |
| Explorer | `auto` host-adaptive | host-adaptive | Inherited | 3 |

The default preset stores `provider: "auto"` and resolves each role against the host's ready provider catalog. On a Magpie-enabled host with those models, Backend and QA resolve to Codex `auto/gpt-6.2-sol` with `xhigh`, Frontend resolves to Antigravity `gemini-4-neon`, and Explorer resolves to Antigravity `gemini-4-hydrogen`. On-demand roles can be made Core in team settings.

## Ordered model pools

An explicitly configured role can save up to six models. It stores its primary in `provider` and `model` and up to five candidates in `additionalModels`. Each entry has its own thinking option, permission mode, and provider features. Entries can share a provider and must have distinct provider and model pairs. The roster lists the available entries in order. If the primary is unavailable, the first ready candidate becomes the effective primary. Candidates are available for rate limits, unavailability, deeper analysis, or a second opinion from a different model. Same-model parallel work uses the effective primary for each instance.

The Advisor gives independent, read-only second opinions on architecture, trade-offs, and root causes. Its automatic pool lists Carbon first with `high` thinking and Astra second with `xhigh` thinking and `service_tier: "default"` when supported. A host with one preferred model uses it alone. A host with neither chooses a regular catalog model without a fallback warning. Astra is the single named high-cost exception in automatic selection.

Team Manager v0.5.0 uses settings schema v6. Each role's `maxConcurrency` is an integer from 1 to 6. The migration fills missing limits with `1` in existing presets and preserves explicit values. An Advisor added by the v3 migration also gets `1`. Role IDs must be unique within a preset, ignoring case. The migration keeps the first occurrence and gives later duplicates stable, unused suffixes. Earlier model, Advisor, model pool, and member ID migrations still apply. Changing capacity updates the team sync fingerprint and preserves existing single-model and model-pool session overrides.

Auto-match and fallback inherit Paseo's session permission defaults. When the catalog is available, the plugin applies an explicit preset mode only if the selected model's provider supports it.

Both lifecycle hooks wait for a valid settings snapshot and retain the last valid one through transient settings errors. The global team switch gates all injection. On Paseo 0.18.x, the create hook scopes policy by workspace ID so workspaces sharing a directory can have independent overrides. Paseo 0.17.1 uses directory policy when the request has no workspace ID. Creation defaults require explicit role metadata and an enabled scope. A supplied model must match a slot to receive its defaults. A role session can inherit enablement from its parent Commander unless it explicitly opts out.

The host provider catalog caches up to 32 directory scopes and invalidates them when providers change. Automatic selection filters retired Gemini Flash entries and foreign models in Antigravity. When a role has no resolved model, the Commander receives instructions to discover one through `list_providers` and `list_models`.

## Parallel dispatch and worktrees

Before dispatching, the Commander checks `team_get_roster` for capacity and sync. `running` and `initializing` instances consume slots. Idle instances of any model leave capacity available, and the Commander prefers to reuse an idle instance whose provider, model, and workspace match the task. It gives each instance one task per batch, names additional instances like `[backend] #2 API tests`, and waits for completion callbacks when a role is at capacity.

Read-only roles can share the current workspace. Roles that write files can share it if their writable paths are strictly disjoint and builds, dependencies, and commits do not conflict. Subagents must avoid concurrent commits or dependency installation. For overlapping files, build or test locks, or competing implementations, the Commander creates a separate worktree and reviews the changes before merging.

Commander instructions apply a soft limit of one concurrent high-cost instance across roles, including Astra and Fable. Carbon × 2 and Carbon + Astra fit that limit. Multiple high-cost instances require an explicit request in the current turn and remain subject to their role limits.

## Changing models in an existing Commander session

Ask a Commander to change a member's model, for example “Switch backend to `codex/auto/gpt-6.2-sol`.” The Commander uses `team_update_member_model` to save an override that locks the role to one model for that session. Clearing the override restores the role's full preset pool.

Starting in v0.3.1, editing a role's model configuration or restoring its defaults in Settings supersedes a session override saved against a different configuration. Overrides from v0.3.0 stay active until reset or rewritten. On the next task, an existing Commander reads the latest roster before dispatching. When a Commander opens or resumes, its instructions also include any detected sync plans for its existing subagents. Paseo 0.17.1's reload API can interrupt a turn, so active sessions get freshness through the live roster.

The Commander checks the live roster before assigning work. An existing session is compared with its exact model in the pool. If that model is unavailable and its provider has another candidate, the Commander waits for the session to become idle before using native `update_agent` to sync it. Both team tools report drift for busy instances as deferred and omit executable sync parameters. When a different provider is needed, the Commander creates replacements only for actual tasks, hands off a context summary, and keeps the original sessions available. Archiving requires an explicit user request.

Model updates preserve existing session permission modes. A new agent can inherit an explicitly configured mode from the exact provider/model slot, including a candidate slot. Automatic matching, fallback and sync plans leave permission mode selection to Paseo or the user. When a controlled feature is cleared, an in-place sync restores its catalog default if the current value differs and the target model's catalog describes that control.

The workspace state RPC includes live direct children of local Commanders in other worktrees. It returns their actual workspace IDs and directories, marks them with `isExternalWorktree`, and computes drift against their parent Commander's plan. A panel scoped to an active local Commander loads that Commander's external children. A workspace-wide view loads them for all active local Commanders, excluding unrelated external agents. When the workspace has exactly one active Commander, the RPC includes its `activeCommanderId` and session overrides. The `team.clear_session_overrides` RPC clears one role or all overrides and serializes the write with `team_update_member_model` for that Commander.

## Roster timeline details

The roster card can render embedded output from `team_get_roster`. Otherwise, the read-only `team.roster_call_detail` RPC looks up the snapshot by agent and timestamp. Each recorded snapshot can bind to one call ID and serve repeat views of that call. If there is no reliable match, including after a daemon restart, the RPC returns the current roster with a live fallback label. Call snapshots and bindings are kept in a bounded, in-memory cache. Timeline data stays at version 1. Older snapshots receive schema defaults for the new capacity and worktree fields.

## Installation

Install the published GitHub source with:

```bash
paseo plugin add git:kogekiplay/paseo-team-manager
```

For local development, clone the repository and install the local plugin directory:

```bash
git clone https://github.com/kogekiplay/paseo-team-manager.git
paseo plugin install /absolute/path/to/paseo-team-manager
```

## Development

From the repository root, install development dependencies and run the checks:

```bash
npm install
npm run typecheck
npm test
```

The plugin uses Paseo-provided runtime libraries and does not require a build command or runtime dependency installation beyond the development dependencies used for typechecking and tests.

## License

Paseo Team Manager is released under the MIT License. See [LICENSE](LICENSE).
