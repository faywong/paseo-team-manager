# Paseo Team Manager

Paseo Team Manager is a Paseo plugin (`>=0.17.1`) that equips top-level project conversations with a configurable Commander role and a reusable team roster. It supports Paseo desktop, web, iOS, and Android clients, including light and dark themes and English and Simplified Chinese interfaces.

## Features

- **Automatic Commander instructions**: New top-level sessions receive structured project coordination instructions, workspace context, active member presets, and ready-to-copy `create_agent` parameters.
- **Direct-edit boundary**: The default Commander policy forbids direct changes to project business source files. The Commander researches, plans, delegates, reviews diffs, validates tests, and reports results.
- **Live roster and sync plans**: `team_get_roster` shows the Core and On-demand roles, their resolved model pools, and drift for the Commander's own live role sessions.
- **Native Paseo collaboration**: The Commander uses Paseo's native `create_agent` and `send_agent_prompt` tools, with `notifyOnFinish` to preserve completion wakeups and the native Subagents track.
- **Role isolation and configuration fallback**: Role labels and metadata receive member-specific defaults for model, mode, thinking level, and provider options. Child sessions receive only their role instructions and do not receive Commander instructions.
- **Cross-platform controls**: A sidebar entry, settings screen, live host provider and model catalog, Composer team selector, `/team` shortcuts, and a `⌘K` Command Center entry provide configuration and status access.
- **Workspace policy**: Global settings, workspace or directory overrides, per-session metadata, and excluded directories determine whether team coordination applies.

Completion callbacks flow one way. The Commander dispatches with `notifyOnFinish: true`, and Paseo delivers the subagent's final report when its turn ends. If a subagent needs to send progress, a blocker, or a question to the Commander through `send_agent_prompt`, it must pass `notifyOnFinish: false`. Acknowledgements and closing messages without a new task end the exchange.

## Default team

The default full-stack preset has three Core roles (常驻): Backend, Frontend, and Advisor. Reviewer, QA, and Explorer are On-demand roles (按需), available when a task or user calls for them.

| Role | Provider and model | Thinking | Mode |
| --- | --- | --- | --- |
| Backend | `auto` host-adaptive | host-adaptive | Inherited |
| Frontend | `auto` host-adaptive | host-adaptive | Inherited |
| Advisor | `antigravity/gemini-4-carbon`, then `codex/auto/gpt-6.2-astra` when available | `high`, then `xhigh` on Astra | Inherited |
| Reviewer | `auto` host-adaptive | host-adaptive | Inherited |
| QA | `auto` host-adaptive | host-adaptive | Inherited |
| Explorer | `auto` host-adaptive | host-adaptive | Inherited |

The default preset stores `provider: "auto"` and resolves each role against the host's ready provider catalog. On a Magpie-enabled host with those models, Backend and QA resolve to Codex `auto/gpt-6.2-sol` with `xhigh`, Frontend resolves to Antigravity `gemini-4-neon`, and Explorer resolves to Antigravity `gemini-4-hydrogen`. On-demand roles can be made Core in team settings.

## Ordered model pools

An explicitly configured role can save up to six models. It stores its primary in `provider` and `model` and up to five candidates in `additionalModels`. Each entry has its own thinking option, permission mode, and provider features. Entries can share a provider and must have distinct provider and model pairs. The roster lists the available entries in order. If the primary is unavailable, the first ready candidate becomes the effective primary. Commanders can select a candidate for availability, deeper analysis, parallel work, or a second opinion.

The Advisor gives independent, read-only second opinions on architecture, trade-offs, and root causes. Its automatic pool lists Carbon first with `high` thinking and Astra second with `xhigh` thinking and `service_tier: "default"` when supported. A host with one preferred model uses it alone. A host with neither chooses a regular catalog model without a fallback warning. Astra is the single named high-cost exception in automatic selection.

Settings schema v3 adds the Advisor to saved `default-fullstack` presets that lack the role. It goes after Frontend when present, or at the end. Existing role settings and custom presets are preserved by this step. Upgrades from settings v1 first apply the existing model migration.

Settings schema v4 fills in `additionalModels: []` for existing members missing that field. It preserves all v3 settings and the fingerprints used by existing single-model session overrides.

Auto-match and fallback inherit Paseo's session permission defaults. When the catalog is available, the plugin applies an explicit preset mode only if the selected model's provider supports it.

The global team switch is a hard gate. When it is disabled, session metadata and workspace overrides cannot enable team behavior. Creation defaults apply only when team mode is enabled for the current directory or workspace and the new agent explicitly carries the team role metadata.

## Changing models in an existing Commander session

Ask a Commander to change a member's model, for example “Switch backend to `codex/auto/gpt-6.2-sol`.” The Commander uses `team_update_member_model` to save an override that locks the role to one model for that session. Clearing the override restores the role's full preset pool.

Starting in v0.3.1, editing a role's model configuration or restoring its defaults in Settings supersedes a session override saved against a different configuration. Overrides from v0.3.0 stay active until reset or rewritten. On the next task, an existing Commander reads the latest roster before dispatching. When a Commander opens or resumes, its instructions also include any detected sync plans for its existing subagents. Paseo 0.17.1's reload API can interrupt a turn, so active sessions get freshness through the live roster.

The Commander checks the live roster before assigning work. An existing session is compared with its exact model in the pool. If that model is unavailable and its provider has another candidate, the Commander uses native `update_agent` to sync to the first candidate from that provider while preserving context. If the provider has no candidate and the Commander has no reusable session, it creates a replacement using the first model in the pool, hands off a context summary, and keeps the original session available. Archiving requires an explicit user request.

Model updates preserve existing session permission modes. A new agent can inherit an explicitly configured preset mode when the override keeps that preset's provider. Auto and cross-provider overrides and replacement plans leave the new session's mode to Paseo. If Paseo requires an explicit mode to create the replacement, the user chooses it for the target provider.

## Roster timeline details

The v0.3.4 roster card uses a timeline transformer to recognize `team_get_roster` calls and a renderer to show expandable details. When the provider includes the tool output in the timeline, the card can render the embedded snapshot or text. Otherwise, the read-only `team.roster_call_detail` RPC looks up the call snapshot by agent and timestamp, and binds a matched call ID for repeat views. If there is no reliable match, including after a daemon restart, the RPC returns the current roster with a live fallback label. Call snapshots and bindings are kept in a bounded, in-memory cache with no extra disk persistence.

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
