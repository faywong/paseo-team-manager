Paseo Team Manager equips top-level Paseo sessions with team commander instructions, adaptive role presets, session-scoped member model updates, and live team status controls so each project session automatically knows how to coordinate role-based subagents.

## How it works

When an agent session opens, Paseo Team Manager inspects its labels and metadata in the `agent.open.before` hook. History loads and background helper agents are skipped.

- Top-level sessions (agents without the `paseo.parent-agent-id` label) are evaluated as commanders according to priority: the global `enabled` toggle acts as the top-level master switch (when off, commander prompt and team tool injection stop across all sessions and workspaces, even if a session or workspace override exists), followed by per-session metadata override, workspace or directory override, excluded directory rules, and finally the auto-apply global default. When active, the plugin appends structured commander instructions and attaches the `team_get_roster` and `team_update_member_model` tools.
- Role subagents (agents carrying `paseo.parent-agent-id` plus a `paseo-team-manager.role` label or metadata role) receive only their role-specific instructions instead of commander instructions.

Commanders delegate work through Paseo's native `create_agent`, `update_agent`, and `send_agent_prompt` MCP tools rather than custom wrapper tools. This preserves Paseo's built-in Subagents track, `notifyOnFinish` completion wakeups, and message queueing. Subagent instructions direct child sessions to end their turn on normal completion so Paseo delivers the result via its completion callback; if a subagent ever needs to proactively contact its parent through `send_agent_prompt`, it must explicitly pass `notifyOnFinish: false` to keep wakeups one-way (parent waits for child) and prevent bidirectional echo loops. When `enforceMemberDefaultsOnCreate` is enabled and team mode is active for that scope, the `agent.create.before` hook fills in omitted model, session mode, thinking level, or provider options only for sessions that explicitly declare a role via `paseo-team-manager.role` metadata, leaving ordinary unassigned sessions and their permission modes unchanged.

### Zero-config host auto-matching and per-role model pools

All six roles in the built-in full-stack preset default to `provider: "auto"`: three Core roles (`backend`, `frontend`, and `advisor`, an architecture advisor kept read-only by role instruction for design trade-offs and independent second opinions) and three On-demand roles (`reviewer`, `qa`, and `explorer`). At runtime, the plugin inspects the live catalog of enabled and ready providers on the connected host and picks a real available model, thinking level, and host-supported provider options for each role.

- Works across Magpie routing groups, native Codex, Claude Code, Antigravity, and other custom providers configured on your host.
- Supports a multi-model pool per role (1 primary model plus up to 5 candidate models across providers, each with its own thinking level, session mode, and provider options) and renders model specs as scannable semantic pill tags across settings, the Team Status panel, and expandable roster timeline cards.
- On hosts where both Antigravity Carbon and Codex Astra are ready, `advisor` auto-matching resolves a host-adaptive dual-model default pool (`antigravity/gemini-4-carbon` and `codex/auto/gpt-6.2-astra`) while silently falling back to standard affordable models on other hosts.
- Automatically avoids high-cost models such as `astra` and `fable` during standard auto-matching and appends `service_tier: "default"` only when the host provider actually exposes that control.
- Session permission mode (`modeId`) stays unset during auto-matching and cross-provider fallback, inheriting the host default permissions. A permission mode is only sent when you explicitly pick one for a specific provider (for example, to enforce read-only permissions on `advisor`, lock a specific provider and explicitly select a read-only or plan mode).
- If a locked provider or model is unavailable on a different machine, the runtime promotes the next ready candidate in that role's pool or falls back to an available host model (or the caller's provider) without overwriting your saved preset, and offers a one-click Apply fallback action in settings.
- When upgrading from an earlier version, existing presets migrate smoothly while preserving all of your existing settings and customizations.

### Session-scoped model updates and subagent sync

You can ask an active commander in natural language to switch a role's model for the current session without editing global presets:

- The commander calls `team_update_member_model`, which validates the requested provider and model against the host catalog and saves the override into the commander session's local `agent.metadata` (`paseo-team-manager.memberOverrides`), along with a baseline fingerprint (`baseFingerprint`) of that preset role's global configuration. Reopening the same session preserves the override, global presets remain untouched, and permission modes are never altered (cross-provider overrides clear `modeId` so host default permissions apply). A session override remains active as long as the role's global configuration baseline matches what was saved; if you later modify that baseline or restore defaults in settings, the latest global preset takes precedence automatically without requiring a manual reset.
- Before dispatching new work, the commander checks `team_get_roster` to automatically pick up the latest resolved models and sync plans for its live child subagents without needing another reminder. When a role changes models within the same provider, `team_get_roster` returns `update_agent` parameters to upgrade the existing subagent in place and preserve its conversation context. When a role changes providers, it returns a `create_agent` replacement handoff plan while keeping the previous child session intact. When a commander session opens or reopens, `agent.open.before` also inspects its drifted child subagents read-only and appends a pending subagent sync list directly to the system instructions.
- The Team Status panel highlights active session model overrides (with one-click per-role reset and clear-all actions) and displays sync drift badges (`Update available` or `Provider changed`) on affected subagents. You can also clear session overrides from the composer with `/team reset-overrides`.

## Setup and requirements

Requires Paseo 0.17.1 or later, and the target agent provider must have Paseo MCP injection enabled (otherwise the commander will not see `team_get_roster`, `team_update_member_model`, or Paseo's native subagent tools). Client controls and panels are built with cross-platform React Native primitives and work on desktop, web, iOS, and Android.

Open Team Manager from the sidebar header, open Settings > Plugins > Team Manager, or run `/team settings` in a workspace composer. All changes save automatically. You can keep roles on Auto-match for portable multi-machine setups, lock all roles to your current host's recommended models with one click, or customize any role individually.

## Capabilities and settings

- General toggles: enable or disable the plugin globally, control whether new top-level sessions auto-enable commander mode, show or hide the composer team selector, and automatically fill missing role defaults when role subagents are created.
- Excluded directories: skip automatic commander mode in selected directories (supporting `~/...` and absolute paths), with a one-click shortcut for `~/Downloads`.
- Team presets: manage multiple team templates, choose a default preset, toggle the "commander must not edit source code directly" rule, and append custom commander instructions.
- Team members, model pools, and host auto-matching: toggle roles between Core and On-demand, add or remove custom roles, choose `Auto-match host (Recommended)` or configure a manual model pool (1 primary plus up to 5 candidates across providers with independent thinking, session mode, and dynamic provider options), lock all auto/fallback roles (including resolved pools) to host defaults, or reset all roles to Auto.
- Live commander prompt preview: inspect and copy the exact Markdown system prompt (using resolved host models) that will be appended to commanders.
- Session model overrides and sync status: update role models for an active commander session via `team_update_member_model`, inspect active overrides and subagent sync drift (`Update available` / `Provider changed`) in the Team Status panel, reset individual overrides or clear all overrides in one click, or run `/team reset-overrides`.
- Expandable roster timeline cards: `team_get_roster` calls render as clickable, expandable roster cards in the conversation timeline. When a provider omits tool outputs, expanding a card reads the call result from the plugin server's in-memory cache and falls back to the workspace's live roster on a cache miss, without writing extra files to disk.
- Composer, panel, and command controls: keep Paseo's native Subagents pill track untouched while switching team mode per session from the composer selector (`Auto`, `Off`, or a specific preset), opening the Team Status or Workspace Team panel from Command Center or `/team`, checking each role's resolved model or fallback badge, reloading an idle session to apply updated instructions immediately, or running `/team` (`status`, `on`, `off`, `auto`, `preset ID`, `reset-overrides`, `settings`).

## Data handling and limits

The plugin does not make network requests to third-party services. Settings, session override metadata, host provider catalog lookups, and workspace agent queries stay local between the Paseo client and its connected daemon host.

When team mode is active for a session, the commander or role instructions appended by the plugin, along with outputs from `team_update_member_model` and the workspace roster, subagent summaries, and sync plans returned when the commander calls `team_get_roster`, are sent to the session's configured agent provider as part of normal conversation context.

`team_get_roster` and `team_update_member_model` read the latest plugin settings and session overrides live during an active session, while injected commander and role system prompts update the next time a session actually opens or is manually reloaded from the Team Status panel. When the plugin is enabled, disabled, or reloaded, Paseo marks idle sessions stale and reopens them automatically on the next prompt. Running turns are not interrupted automatically.
