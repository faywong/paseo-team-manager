import assert from "node:assert/strict";
import { test } from "node:test";
import {
  extractEmbeddedRosterOutput, formatToolCallErrorText, isRosterToolName,
  ROSTER_TIMELINE_KIND, ROSTER_TIMELINE_VERSION, RosterTimelineItemDataSchema,
} from "../roster-timeline.ts";

const member = {
  roleId: "backend", name: "Backend", enabled: true, status: "explicit",
  configuredProvider: "codex", configuredModel: "model", provider: "codex", model: "model",
};
const agent = {
  agentId: "child", roleId: "backend", title: null, provider: "codex", model: null, status: "idle",
};
const roster = { enabled: true, presetId: "fullstack", members: [member], agents: [agent] };

test("recognizes only the bare tool name and supported Paseo namespaces", () => {
  for (const name of [
    "team_get_roster", "PASEO.TEAM_GET_ROSTER \n", "paseo_checkout-2.team_get_roster",
    "mcp_paseo_team_get_roster", " mcp__paseo__team_get_roster ", "mcp__paseo_dev-test_2__team_get_roster",
  ]) assert.equal(isRosterToolName(name), true, name);

  for (const name of [
    "", "other.team_get_roster", "paseo.team_update_member_model", "paseox.team_get_roster",
    "paseo_checkout.test.team_get_roster", "mcp__other__team_get_roster", "mcp_paseo_team_get_roster_extra",
  ]) assert.equal(isRosterToolName(name), false, name);
});

test("extracts MCP structured content with the preferred members and joined Markdown", () => {
  const { snapshot, text } = extractEmbeddedRosterOutput({
    structuredContent: {
      ...roster, preset: { name: "Full Stack" }, presetName: "Alternate",
      resolvedMembers: [], source: "agent-metadata", excludedByDirectory: "/excluded",
      members: [{ ...member, overriddenInSession: true, createAgentParams: { options: {} } }],
      agents: [{ ...agent, syncStatus: "update-in-place", targetProviderModel: "codex/model" }],
    },
    content: [{ type: "text", text: "# Roster" }, { type: "image", text: "Ignored" }, { type: "text", text: "Backend" }],
  });
  assert.equal(text, "# Roster\n\nBackend");
  assert.deepEqual(snapshot, {
    enabled: true, presetId: "fullstack", presetName: "Full Stack", source: "agent-metadata",
    excludedByDirectory: "/excluded", agentListError: null, markdownText: text,
    members: [{
      ...member, responsibilities: "", thinkingOptionId: "", modeId: "", poolModels: [],
      maxConcurrency: 1, runningCount: 0, idleCount: 0, availableSlots: 0,
      fallbackReason: null, overriddenInSession: true,
    }],
    agents: [{
      ...agent, agentWorkspaceId: null, cwd: null, isExternalWorktree: false,
      syncStatus: "update-in-place", syncReason: null, targetProviderModel: "codex/model",
    }],
  });
});

test("v1 timeline snapshots preserve role capacity and child worktree metadata", () => {
  const capacity = { maxConcurrency: 3, runningCount: 2, idleCount: 4, availableSlots: 1 };
  const location = { agentWorkspaceId: "worktree-2", cwd: "/project/worktree-2", isExternalWorktree: true };
  const { embeddedSnapshot } = RosterTimelineItemDataSchema.parse({
    callId: "call", toolName: "team_get_roster", status: "completed", phase: "complete",
    embeddedSnapshot: {
      ...roster, presetName: "Full Stack",
      members: [{ ...member, ...capacity }],
      agents: [{ ...agent, ...location }],
    },
  });
  assert.ok(embeddedSnapshot);
  const { maxConcurrency, runningCount, idleCount, availableSlots } = embeddedSnapshot.members[0];
  assert.deepEqual({ maxConcurrency, runningCount, idleCount, availableSlots }, capacity);
  const { agentWorkspaceId, cwd, isExternalWorktree } = embeddedSnapshot.agents[0];
  assert.deepEqual({ agentWorkspaceId, cwd, isExternalWorktree }, location);
});

test("embedded roster parsing preserves model order and candidate settings across supported envelopes", () => {
  const poolModels = [
    { provider: "codex", model: "model", thinkingOptionId: "high", modeId: "", features: {} },
    { provider: "other", model: "other-model", thinkingOptionId: "", modeId: "plan", features: { trace: false } },
  ];
  const members = [{ ...member, poolModels }];
  for (const output of [
    { structuredContent: { ...roster, members } },
    { details: { ...roster, members: undefined, resolvedMembers: members } },
    { ...roster, members },
  ]) assert.deepEqual(extractEmbeddedRosterOutput(output).snapshot?.members[0].poolModels, poolModels);
});

test("supports OMP details and direct snapshot data with name and member fallbacks", () => {
  const omp = extractEmbeddedRosterOutput({
    details: { ...roster, members: undefined, resolvedMembers: [member], presetName: "OMP preset" },
    content: [{ type: "text", text: "OMP roster" }],
  });
  assert.equal(omp.snapshot?.presetName, "OMP preset");
  assert.equal(omp.snapshot?.members[0].roleId, "backend");
  assert.equal(omp.snapshot?.markdownText, "OMP roster");

  const direct = extractEmbeddedRosterOutput({ ...roster, markdownText: "Saved roster" });
  assert.equal(direct.snapshot?.presetName, "fullstack");
  assert.equal(direct.snapshot?.source, null);
  assert.equal(direct.snapshot?.agents[0].syncStatus, null);
  assert.equal(direct.text, "Saved roster");
});

test("keeps distinct Markdown from structured data and text blocks without duplicating identical text", () => {
  const content = [{ type: "text", text: "More details" }];
  const distinct = extractEmbeddedRosterOutput({ details: { ...roster, markdownText: "Source" }, content });
  assert.equal(distinct.snapshot?.markdownText, "Source\n\nMore details");
  const duplicate = extractEmbeddedRosterOutput({ details: { ...roster, markdownText: "More details" }, content });
  assert.equal(duplicate.snapshot?.markdownText, "More details");
});

test("retains text even when structure is absent or invalid", () => {
  assert.deepEqual(extractEmbeddedRosterOutput("Raw roster"), { snapshot: null, text: "Raw roster" });
  assert.deepEqual(extractEmbeddedRosterOutput({ content: [{ type: "text", text: "  " }, { type: "text", text: "Only text" }] }),
    { snapshot: null, text: "Only text" });
  assert.deepEqual(extractEmbeddedRosterOutput({ structuredContent: { ...roster, agents: ["invalid"] }, text: "Visible" }),
    { snapshot: null, text: "Visible" });
  for (const value of [null, undefined, {}, " ", { content: [{ type: "image" }, null] }]) {
    assert.deepEqual(extractEmbeddedRosterOutput(value), { snapshot: null, text: null });
  }
});

test("timeline data supplies nullable defaults and validates phase and status", () => {
  assert.equal(ROSTER_TIMELINE_KIND, "team-roster-call");
  assert.equal(ROSTER_TIMELINE_VERSION, 1);
  const data = { callId: "call-1", toolName: "team_get_roster", status: "running", phase: "streaming" };
  assert.deepEqual(RosterTimelineItemDataSchema.parse(data), {
    ...data, errorText: null, embeddedSnapshot: null, embeddedText: null,
  });
  assert.equal(RosterTimelineItemDataSchema.safeParse({ ...data, status: "pending" }).success, false);
  assert.equal(RosterTimelineItemDataSchema.safeParse({ ...data, phase: "done" }).success, false);
});

test("formats tool errors from strings, error objects, and serializable data", () => {
  assert.equal(formatToolCallErrorText("Tool failed"), "Tool failed");
  assert.equal(formatToolCallErrorText(new Error("Tool failed")), "Tool failed");
  assert.equal(formatToolCallErrorText({ message: "Preferred", content: "More" }), "Preferred");
  assert.equal(formatToolCallErrorText({ message: "", content: "Tool content" }), "Tool content");
  assert.equal(formatToolCallErrorText({ code: 12 }), '{"code":12}');
  const cyclic: { self?: unknown } = {};
  cyclic.self = cyclic;
  for (const value of [undefined, null, " ", { message: "" }, cyclic]) {
    assert.equal(formatToolCallErrorText(value), null);
  }
});
