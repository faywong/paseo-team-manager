import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ToolCallTimelineItem } from "@getpaseo/protocol/agent-types";
import {
  ROSTER_TIMELINE_KIND,
  ROSTER_TIMELINE_VERSION,
  RosterTimelineItemDataSchema,
  type RosterSnapshot,
  type RosterSnapshotMember,
} from "../../shared/roster-timeline.ts";
import {
  describeRosterCardHeaderState,
  formatLocalTimeHms,
  formatRosterMemberConfig,
  getAgentRuntimeStatusTone,
  getAgentStatusLabelKey,
  getAgentSyncStatusTone,
  getHeaderSummaryTone,
  getRosterMemberPoolSpecs,
  groupRosterMembers,
  isPendingSyncStatus,
  shouldAutoFetchRosterDetail,
  summarizeRosterSnapshot,
  toSafeIsoTimestamp,
  transformRosterToolCall,
} from "../roster-timeline-model.ts";

function makeMember(
  overrides: Partial<RosterSnapshotMember> = {},
): RosterSnapshotMember {
  return {
    roleId: "backend",
    name: "Backend Engineer",
    enabled: true,
    responsibilities: "APIs and storage",
    status: "explicit",
    configuredProvider: "codex",
    configuredModel: "gpt-5.4",
    provider: "codex",
    model: "gpt-5.4",
    thinkingOptionId: "high",
    modeId: "auto",
    fallbackReason: null,
    overriddenInSession: false,
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<RosterSnapshot> = {}): RosterSnapshot {
  return {
    enabled: true,
    presetId: "default-fullstack",
    presetName: "Full-stack Development Team",
    source: "global-default",
    excludedByDirectory: null,
    members: [
      makeMember({ roleId: "backend", name: "Backend", enabled: true }),
      makeMember({
        roleId: "frontend",
        name: "Frontend",
        enabled: true,
        status: "auto-matched",
      }),
      makeMember({
        roleId: "qa",
        name: "QA Engineer",
        enabled: false,
        status: "fallback-host",
        fallbackReason: "Configured provider unavailable",
      }),
    ],
    agents: [
      {
        agentId: "ag-1",
        roleId: "backend",
        title: "Backend worker",
        provider: "codex",
        model: "gpt-5.4",
        status: "running",
        syncStatus: "in-sync",
        syncReason: null,
        targetProviderModel: null,
      },
      {
        agentId: "ag-2",
        roleId: "frontend",
        title: "Frontend worker",
        provider: "codex",
        model: "gpt-5.3",
        status: "idle",
        syncStatus: "update-in-place",
        syncReason: "Model changed",
        targetProviderModel: "codex/gpt-5.4",
      },
      {
        agentId: "ag-3",
        roleId: "qa",
        title: "Closed QA worker",
        provider: "claude",
        model: "claude-sonnet",
        status: "closed",
        syncStatus: "replace-provider",
        syncReason: "Provider changed",
        targetProviderModel: "codex/gpt-5.4",
      },
    ],
    agentListError: null,
    markdownText: null,
    ...overrides,
  };
}

describe("transformRosterToolCall", () => {
  it("returns undefined for non-roster tool calls", () => {
    const item: ToolCallTimelineItem = {
      type: "tool_call",
      callId: "call-1",
      name: "team_update_member_model",
      status: "completed",
      error: null,
      detail: { type: "unknown", input: {}, output: null },
    };
    assert.equal(transformRosterToolCall({ item, phase: "complete" }), undefined);

    const shellItem: ToolCallTimelineItem = {
      type: "tool_call",
      callId: "call-2",
      name: "shell",
      status: "completed",
      error: null,
      detail: { type: "shell", command: "ls" },
    };
    assert.equal(
      transformRosterToolCall({ item: shellItem, phase: "complete" }),
      undefined,
    );
  });

  it("transforms Antigravity empty-output roster calls into valid plugin timeline items", () => {
    for (const name of [
      "team_get_roster",
      "paseo.team_get_roster",
      "paseo_local.team_get_roster",
      "mcp_paseo_team_get_roster",
      "mcp__paseo__team_get_roster",
      "mcp__paseo_dev__team_get_roster",
    ]) {
      const item: ToolCallTimelineItem = {
        type: "tool_call",
        callId: `call-${name}`,
        name,
        status: "completed",
        error: null,
        detail: { type: "unknown", input: {}, output: null },
      };
      const result = transformRosterToolCall({ item, phase: "complete" });
      assert.ok(result, `Expected transform result for ${name}`);
      assert.equal(result.items.length, 1);
      const pluginItem = result.items[0];
      assert.equal(pluginItem.type, "plugin");
      assert.equal(pluginItem.id, item.callId);
      assert.equal(pluginItem.kind, ROSTER_TIMELINE_KIND);
      assert.equal(pluginItem.version, ROSTER_TIMELINE_VERSION);

      const parsed = RosterTimelineItemDataSchema.safeParse(pluginItem.data);
      assert.equal(parsed.success, true);
      if (parsed.success) {
        assert.equal(parsed.data.callId, item.callId);
        assert.equal(parsed.data.toolName, name);
        assert.equal(parsed.data.status, "completed");
        assert.equal(parsed.data.phase, "complete");
        assert.equal(parsed.data.errorText, null);
        assert.equal(parsed.data.embeddedSnapshot, null);
        assert.equal(parsed.data.embeddedText, null);
      }
    }
  });

  it("extracts embedded structured snapshots when provider returns MCP output", () => {
    const snapshot = makeSnapshot();
    const item: ToolCallTimelineItem = {
      type: "tool_call",
      callId: "call-embedded",
      name: "team_get_roster",
      status: "completed",
      error: null,
      detail: {
        type: "unknown",
        input: {},
        output: {
          structuredContent: snapshot,
          content: [{ type: "text", text: "## Team Roster" }],
        },
      },
    };
    const result = transformRosterToolCall({ item, phase: "complete" });
    assert.ok(result);
    const parsed = RosterTimelineItemDataSchema.parse(result.items[0].data);
    assert.equal(parsed.embeddedSnapshot?.presetId, "default-fullstack");
    assert.equal(parsed.embeddedSnapshot?.members.length, 3);
    assert.equal(parsed.embeddedText, "## Team Roster");
    assert.equal(parsed.errorText, null);
  });

  it("falls back to embedded text when output has text blocks but no structured snapshot", () => {
    const item: ToolCallTimelineItem = {
      type: "tool_call",
      callId: "call-text",
      name: "team_get_roster",
      status: "completed",
      error: null,
      detail: {
        type: "unknown",
        input: {},
        output: {
          content: [{ type: "text", text: "Plain roster summary" }],
        },
      },
    };
    const result = transformRosterToolCall({ item, phase: "complete" });
    assert.ok(result);
    const parsed = RosterTimelineItemDataSchema.parse(result.items[0].data);
    assert.equal(parsed.embeddedSnapshot, null);
    assert.equal(parsed.embeddedText, "Plain roster summary");
  });

  it("ignores non-unknown detail payloads and extracts errorText only on failed status", () => {
    const failedItem: ToolCallTimelineItem = {
      type: "tool_call",
      callId: "call-failed",
      name: "team_get_roster",
      status: "failed",
      error: { message: "Daemon unreachable" },
      detail: { type: "plain_text", text: "ignored" },
    };
    const result = transformRosterToolCall({
      item: failedItem,
      phase: "streaming",
    });
    assert.ok(result);
    const parsed = RosterTimelineItemDataSchema.parse(result.items[0].data);
    assert.equal(parsed.phase, "streaming");
    assert.equal(parsed.status, "failed");
    assert.equal(parsed.errorText, "Daemon unreachable");
    assert.equal(parsed.embeddedSnapshot, null);
    assert.equal(parsed.embeddedText, null);
  });
});

describe("roster snapshot grouping and summary helpers", () => {
  it("groups enabled and optional members preserving order", () => {
    const snapshot = makeSnapshot();
    const grouped = groupRosterMembers(snapshot.members);
    assert.deepEqual(
      grouped.enabled.map((item) => item.roleId),
      ["backend", "frontend"],
    );
    assert.deepEqual(
      grouped.optional.map((item) => item.roleId),
      ["qa"],
    );
  });

  it("computes enabled, total, live subagent, running, and pending sync counts", () => {
    const snapshot = makeSnapshot();
    const stats = summarizeRosterSnapshot(snapshot);
    assert.deepEqual(stats, {
      enabledCount: 2,
      optionalCount: 1,
      totalMembers: 3,
      liveAgentCount: 2,
      runningAgentCount: 1,
      pendingSyncCount: 1,
    });
  });

  it("describes collapsed header state and summary tone across lifecycle states", () => {
    const snapshot = makeSnapshot();
    const withDrift = describeRosterCardHeaderState({
      status: "completed",
      snapshot,
      hasEmbeddedText: false,
      hasError: false,
    });
    assert.equal(withDrift.kind, "snapshot");
    if (withDrift.kind === "snapshot") {
      assert.equal(withDrift.presetName, "Full-stack Development Team");
      assert.equal(withDrift.enabledCount, 2);
      assert.equal(withDrift.liveAgentCount, 2);
      assert.equal(withDrift.runningAgentCount, 1);
      assert.equal(withDrift.pendingSyncCount, 1);
    }
    assert.equal(getHeaderSummaryTone(withDrift), "statusWarning");

    const cleanSnapshot = makeSnapshot({
      agents: [
        {
          agentId: "ag-1",
          roleId: "backend",
          title: "Backend",
          provider: "codex",
          model: "gpt-5.4",
          status: "idle",
          syncStatus: "in-sync",
          syncReason: null,
          targetProviderModel: null,
        },
      ],
    });
    const cleanState = describeRosterCardHeaderState({
      status: "completed",
      snapshot: cleanSnapshot,
      hasEmbeddedText: false,
      hasError: false,
    });
    assert.equal(getHeaderSummaryTone(cleanState), "foregroundMuted");

    const runningState = describeRosterCardHeaderState({
      status: "running",
      snapshot: null,
      hasEmbeddedText: false,
      hasError: false,
    });
    assert.equal(runningState.kind, "running");
    assert.equal(getHeaderSummaryTone(runningState), "accent");

    const failedState = describeRosterCardHeaderState({
      status: "failed",
      snapshot: null,
      hasEmbeddedText: false,
      hasError: true,
    });
    assert.equal(failedState.kind, "failed");
    assert.equal(getHeaderSummaryTone(failedState), "statusDanger");

    // Even when the user manually views the current live roster, failed/canceled headers stay protected
    const failedWithManualSnapshot = describeRosterCardHeaderState({
      status: "failed",
      snapshot,
      hasEmbeddedText: false,
      hasError: false,
    });
    assert.equal(failedWithManualSnapshot.kind, "failed");
    assert.equal(getHeaderSummaryTone(failedWithManualSnapshot), "statusDanger");

    const canceledWithSnapshot = describeRosterCardHeaderState({
      status: "canceled",
      snapshot,
      hasEmbeddedText: false,
      hasError: false,
    });
    assert.equal(canceledWithSnapshot.kind, "canceled");
    assert.equal(getHeaderSummaryTone(canceledWithSnapshot), "foregroundMuted");

    const lazyState = describeRosterCardHeaderState({
      status: "completed",
      snapshot: null,
      hasEmbeddedText: false,
      hasError: false,
    });
    assert.equal(lazyState.kind, "lazy");
    assert.equal(getHeaderSummaryTone(lazyState), "foregroundMuted");
  });
});

describe("status tones, config formatting, timestamps, and auto-fetch guard", () => {
  it("maps sync and runtime statuses to theme color tokens and label keys", () => {
    assert.equal(getAgentSyncStatusTone("in-sync"), "statusSuccess");
    assert.equal(getAgentSyncStatusTone("update-in-place"), "statusWarning");
    assert.equal(getAgentSyncStatusTone("replace-provider"), "statusDanger");
    assert.equal(getAgentSyncStatusTone("unresolved"), "statusDanger");
    assert.equal(getAgentSyncStatusTone(null), "foregroundMuted");

    assert.equal(isPendingSyncStatus("in-sync"), false);
    assert.equal(isPendingSyncStatus("update-in-place"), true);
    assert.equal(isPendingSyncStatus("replace-provider"), true);
    assert.equal(isPendingSyncStatus("unresolved"), true);

    assert.equal(getAgentRuntimeStatusTone("running"), "accent");
    assert.equal(getAgentRuntimeStatusTone("idle"), "statusSuccess");
    assert.equal(getAgentRuntimeStatusTone("initializing"), "statusWarning");
    assert.equal(getAgentRuntimeStatusTone("error"), "statusDanger");
    assert.equal(getAgentRuntimeStatusTone("closed"), "foregroundMuted");

    assert.equal(getAgentStatusLabelKey("running"), "panel.agentStatuses.running");
    assert.equal(getAgentStatusLabelKey("idle"), "panel.agentStatuses.idle");
    assert.equal(getAgentStatusLabelKey("unknown"), "panel.agentStatuses.closed");
  });

  it("formats member provider/model with localized thinking and mode labels", () => {
    const member = makeMember({
      provider: "codex",
      model: "gpt-5.4",
      thinkingOptionId: "high",
      modeId: "read-only",
    });
    assert.equal(
      formatRosterMemberConfig(member, "en"),
      "codex/gpt-5.4 · high · read-only",
    );
    assert.equal(
      formatRosterMemberConfig(member, "zh-CN"),
      "codex/gpt-5.4 · 高 · 只读",
    );
    assert.equal(
      formatRosterMemberConfig(
        makeMember({ provider: "auto", model: "", thinkingOptionId: "", modeId: "" }),
        "zh-CN",
      ),
      "",
    );
  });

  it("formats valid timestamps as local HH:mm:ss and rejects invalid inputs safely", () => {
    const sample = new Date(2026, 4, 15, 9, 5, 7);
    assert.equal(formatLocalTimeHms(sample), "09:05:07");
    assert.match(formatLocalTimeHms(sample.toISOString()) ?? "", /^\d{2}:\d{2}:\d{2}$/);
    assert.equal(formatLocalTimeHms("not-a-date"), null);
    assert.equal(formatLocalTimeHms(new Date(Number.NaN)), null);
    assert.equal(formatLocalTimeHms(""), null);
    assert.equal(formatLocalTimeHms(null), null);

    assert.equal(toSafeIsoTimestamp(sample), sample.toISOString());
    assert.equal(toSafeIsoTimestamp(new Date(Number.NaN)), undefined);
    assert.equal(toSafeIsoTimestamp("invalid"), undefined);
    assert.equal(toSafeIsoTimestamp(null), undefined);
  });

  it("decides when expanding a card should trigger on-demand RPC loading", () => {
    assert.equal(
      shouldAutoFetchRosterDetail({
        status: "completed",
        embeddedSnapshot: null,
        embeddedText: null,
        errorText: null,
      }),
      true,
    );
    assert.equal(
      shouldAutoFetchRosterDetail({
        status: "completed",
        embeddedSnapshot: makeSnapshot(),
        embeddedText: null,
        errorText: null,
      }),
      false,
    );
    assert.equal(
      shouldAutoFetchRosterDetail({
        status: "completed",
        embeddedSnapshot: null,
        embeddedText: "raw text",
        errorText: null,
      }),
      false,
    );
    assert.equal(
      shouldAutoFetchRosterDetail({
        status: "running",
        embeddedSnapshot: null,
        embeddedText: null,
        errorText: null,
      }),
      false,
    );
    assert.equal(
      shouldAutoFetchRosterDetail({
        status: "failed",
        embeddedSnapshot: null,
        embeddedText: null,
        errorText: "boom",
      }),
      false,
    );
    assert.equal(
      shouldAutoFetchRosterDetail({
        status: "failed",
        embeddedSnapshot: null,
        embeddedText: null,
        errorText: null,
      }),
      false,
    );
    assert.equal(
      shouldAutoFetchRosterDetail({
        status: "canceled",
        embeddedSnapshot: null,
        embeddedText: null,
        errorText: null,
      }),
      false,
    );
  });

  it("extracts multi-model pool specs and falls back cleanly for legacy snapshots without poolModels", () => {
    const dualPoolMember = makeMember({
      roleId: "advisor",
      name: "Architecture Advisor",
      status: "auto-matched",
      provider: "antigravity",
      model: "gemini-4-carbon",
      thinkingOptionId: "high",
      modeId: "",
      poolModels: [
        {
          provider: "antigravity",
          model: "gemini-4-carbon",
          thinkingOptionId: "high",
          modeId: "",
          features: {},
        },
        {
          provider: "codex",
          model: "auto/gpt-6.2-astra",
          thinkingOptionId: "xhigh",
          modeId: "",
          features: { service_tier: "default" },
        },
      ],
    });
    assert.deepEqual(getRosterMemberPoolSpecs(dualPoolMember), dualPoolMember.poolModels);

    // Legacy snapshot member omitting poolModels builds 1-item fallback spec
    const legacyMember = makeMember({
      provider: "codex",
      model: "gpt-5.4",
      thinkingOptionId: "high",
      modeId: "read-only",
      poolModels: undefined,
    });
    assert.deepEqual(getRosterMemberPoolSpecs(legacyMember), [
      {
        provider: "codex",
        model: "gpt-5.4",
        thinkingOptionId: "high",
        modeId: "read-only",
        features: {},
      },
    ]);

    // Unresolved auto member without poolModels returns empty array
    const unresolvedAuto = makeMember({
      provider: "auto",
      model: "",
      thinkingOptionId: "",
      modeId: "",
      poolModels: [],
    });
    assert.deepEqual(getRosterMemberPoolSpecs(unresolvedAuto), []);

    // Embedded multi-model snapshot round-trips through transformRosterToolCall
    const embeddedItem: ToolCallTimelineItem = {
      type: "tool_call",
      callId: "call-multi-pool",
      name: "team_get_roster",
      status: "completed",
      error: null,
      detail: {
        type: "unknown",
        input: {},
        output: {
          structuredContent: makeSnapshot({ members: [dualPoolMember] }),
        },
      },
    };
    const transformed = transformRosterToolCall({
      item: embeddedItem,
      phase: "complete",
    });
    assert.ok(transformed);
    const parsed = RosterTimelineItemDataSchema.parse(transformed.items[0].data);
    assert.equal(parsed.embeddedSnapshot?.members[0]?.poolModels.length, 2);
    assert.deepEqual(
      parsed.embeddedSnapshot?.members[0]?.poolModels[1],
      dualPoolMember.poolModels?.[1],
    );
  });

  it("counts running and initializing subagents and preserves v0.5.0 concurrency/worktree fields with legacy v1 compatibility", () => {
    const parallelSnapshot = makeSnapshot({
      members: [
        makeMember({
          roleId: "backend",
          name: "Backend",
          maxConcurrency: 3,
          runningCount: 2,
          idleCount: 1,
          availableSlots: 1,
        }),
      ],
      agents: [
        {
          agentId: "ag-run",
          roleId: "backend",
          title: "[backend #1] API",
          provider: "codex",
          model: "gpt-5.4",
          status: "running",
          agentWorkspaceId: "ws-main",
          cwd: "/Users/dev/app",
          isExternalWorktree: false,
          syncStatus: "in-sync",
          syncReason: null,
          targetProviderModel: null,
        },
        {
          agentId: "ag-init-wt",
          roleId: "backend",
          title: "[backend #2] Worker",
          provider: "codex",
          model: "gpt-5.4",
          status: "initializing",
          agentWorkspaceId: "ws-wt-2",
          cwd: "/Users/dev/.paseo/worktrees/wt-backend-2",
          isExternalWorktree: true,
          syncStatus: "in-sync",
          syncReason: null,
          targetProviderModel: null,
        },
        {
          agentId: "ag-idle",
          roleId: "backend",
          title: "[backend #3] Idle",
          provider: "codex",
          model: "gpt-5.4",
          status: "idle",
          syncStatus: "in-sync",
          syncReason: null,
          targetProviderModel: null,
        },
        {
          agentId: "ag-closed",
          roleId: "backend",
          title: "[backend #4] Closed",
          provider: "codex",
          model: "gpt-5.4",
          status: "closed",
          syncStatus: "in-sync",
          syncReason: null,
          targetProviderModel: null,
        },
      ],
    });

    const stats = summarizeRosterSnapshot(parallelSnapshot);
    assert.equal(stats.liveAgentCount, 3);
    assert.equal(stats.runningAgentCount, 2);

    const header = describeRosterCardHeaderState({
      status: "completed",
      snapshot: parallelSnapshot,
      hasEmbeddedText: false,
      hasError: false,
    });
    assert.equal(header.kind, "snapshot");
    if (header.kind === "snapshot") {
      assert.equal(header.runningAgentCount, 2);
      assert.equal(header.liveAgentCount, 3);
      assert.equal(header.pendingSyncCount, 0);
    }

    // Legacy v1 snapshot omitting all v0.5.0 fields parses and summarizes safely
    const legacyRawSnapshot = {
      enabled: true,
      presetId: "default-fullstack",
      presetName: "Legacy Team",
      members: [
        {
          roleId: "backend",
          name: "Backend",
          enabled: true,
          status: "explicit",
          configuredProvider: "codex",
          configuredModel: "gpt-5.4",
          provider: "codex",
          model: "gpt-5.4",
        },
      ],
      agents: [
        {
          agentId: "ag-legacy",
          roleId: "backend",
          title: "Legacy backend",
          provider: "codex",
          model: "gpt-5.4",
          status: "idle",
        },
      ],
    };

    const legacyItem: ToolCallTimelineItem = {
      type: "tool_call",
      callId: "call-legacy-v1",
      name: "team_get_roster",
      status: "completed",
      error: null,
      detail: {
        type: "unknown",
        input: {},
        output: { structuredContent: legacyRawSnapshot },
      },
    };
    const transformed = transformRosterToolCall({
      item: legacyItem,
      phase: "complete",
    });
    assert.ok(transformed);
    const parsed = RosterTimelineItemDataSchema.parse(transformed.items[0].data);
    assert.equal(parsed.embeddedSnapshot?.members[0]?.maxConcurrency, 1);
    assert.equal(parsed.embeddedSnapshot?.members[0]?.runningCount, 0);
    assert.equal(parsed.embeddedSnapshot?.members[0]?.idleCount, 0);
    assert.equal(parsed.embeddedSnapshot?.members[0]?.availableSlots, 0);
    assert.equal(parsed.embeddedSnapshot?.agents[0]?.isExternalWorktree, false);
    assert.equal(parsed.embeddedSnapshot?.agents[0]?.agentWorkspaceId, null);
    assert.equal(parsed.embeddedSnapshot?.agents[0]?.cwd, null);
    assert.equal(
      summarizeRosterSnapshot(parsed.embeddedSnapshot!).runningAgentCount,
      0,
    );
  });
});
