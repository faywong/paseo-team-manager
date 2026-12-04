import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { clearSessionOverridesRpc, getRosterCallDetailRpc, getWorkspaceTeamStateRpc, previewCommanderPromptRpc, type RosterCallDetailInput } from "../../shared/contracts.ts";
import { RosterSnapshotSchema } from "../../shared/roster-timeline.ts";
import {
  DEFAULT_TEAM_SETTINGS, getMemberModelSpecs, LABEL_KEYS, METADATA_KEYS, PARENT_AGENT_ID_LABEL, parseTeamSettings, TeamPresetSchema,
} from "../../shared/settings.ts";
import type { HostAgent, HostPaseoApi } from "../paseo-types.ts";
import { createRosterHistory } from "../roster-history.ts";
import { handlePreviewCommanderPrompt, handleRosterCallDetail, handleWorkspaceTeamState, registerTeamRpcs } from "../rpc.ts";

const homeDir = "/Users/tester";
const cwd = `${homeDir}/project`;
const agentId = "commander";
const recordedAt = "2026-12-01T10:00:00.000Z";
const savedSnapshot = RosterSnapshotSchema.parse({
  enabled: true, presetId: "old-settings", presetName: "Old settings", agents: [],
  members: [{
    roleId: "advisor", name: "Advisor", enabled: true, status: "explicit",
    configuredProvider: "claude", configuredModel: "claude-sonnet", provider: "claude", model: "claude-sonnet",
    poolModels: [
      { provider: "claude", model: "claude-sonnet", thinkingOptionId: "high" },
      { provider: "codex", model: "gpt-5.4", modeId: "auto", features: { service_tier: "default" } },
    ],
  }],
});
const settings = { getSettings: () => DEFAULT_TEAM_SETTINGS, waitReady: async () => {} };
const unusedPaseo = {} as HostPaseoApi;

test("the preview RPC round-trips manual pools and defaults older summaries to an empty array", () => {
  const [preset] = DEFAULT_TEAM_SETTINGS.presets;
  const draft = TeamPresetSchema.parse({ ...preset, members: [{
    ...preset.members[0], provider: "claude", model: "claude-sonnet", thinkingOptionId: "high",
    additionalModels: [{ provider: "codex", model: "gpt-5.4", modeId: "auto" }],
  }] });
  const input = previewCommanderPromptRpc.input.parse({ preset: draft });
  const output = previewCommanderPromptRpc.output.parse(handlePreviewCommanderPrompt(input, DEFAULT_TEAM_SETTINGS, homeDir));
  assert.deepEqual(output.resolvedMembers[0].poolModels, getMemberModelSpecs(draft.members[0]));
  assert.match(output.commanderPrompt, /- 候选 2：`\{"provider":"codex\/gpt-5\.4","settings":\{"modeId":"auto"\}\}`/);
  const { poolModels: _poolModels, ...legacy } = output.resolvedMembers[0];
  assert.deepEqual(previewCommanderPromptRpc.output.parse({ ...output, resolvedMembers: [legacy] }).resolvedMembers[0].poolModels, []);
});

test("the registered RPC returns a recorded snapshot without accessing settings, catalog, or the agent", async () => {
  const history = createRosterHistory();
  const completedAtMs = Date.parse(recordedAt);
  history.record(agentId, { startedAtMs: completedAtMs - 200, completedAtMs, snapshot: savedSnapshot });
  const handlers = new Map<string, (input: RosterCallDetailInput, context: { paseo: HostPaseoApi }) => unknown>();
  const server = {
    handle: (rpc: { name: string }, handler: NonNullable<ReturnType<typeof handlers.get>>) => handlers.set(rpc.name, handler),
  } as unknown as Pick<PluginServerContext, "handle">;
  registerTeamRpcs(server, {
    getSettings: () => assert.fail("recorded lookup read settings"),
    waitReady: async () => assert.fail("recorded lookup waited for settings"),
    isReady: () => assert.fail("recorded lookup checked settings"),
  }, homeDir, undefined, history);
  const handle = handlers.get(getRosterCallDetailRpc.name);
  assert.ok(handle);
  const expected = { found: true, source: "recorded", error: null, recordedAt, snapshot: savedSnapshot };
  for (const timestamp of [recordedAt, undefined]) {
    const input = getRosterCallDetailRpc.input.parse({ agentId, callId: "call", timestamp });
    assert.deepEqual(getRosterCallDetailRpc.output.parse(await handle(input, { paseo: unusedPaseo })), expected);
  }
  assert.equal(getRosterCallDetailRpc.input.safeParse({ agentId, callId: "" }).success, false);
});

test("workspace panel calculates child drift per parent and exposes a unique active commander", async () => {
  const featureOverrides = { backend: { provider: "codex", model: "parent-one-model" } };
  const agent = (id: string, fields: Partial<HostAgent> = {}) => ({
    id, cwd, workspaceId: "workspace", provider: "codex", labels: {}, title: id, model: "old",
    currentModeId: null, updatedAt: recordedAt, status: "idle" as const, ...fields,
  });
  const child = (id: string, parentId: string, fields: Partial<HostAgent> = {}) => agent(id, {
    labels: { [PARENT_AGENT_ID_LABEL]: parentId, [LABEL_KEYS.role]: "backend" }, ...fields,
  });
  const entries = [
    agent("one", { metadata: { [METADATA_KEYS.memberOverrides]: featureOverrides } }),
    agent("two", { cwd: `${cwd}/alt`, metadata: { [METADATA_KEYS.memberOverrides]: { backend: { provider: "claude", model: "parent-two-model" } } } }),
    agent("closed", { status: "closed" }),
    agent("background", { background: true }),
    agent("archived", { archivedAt: recordedAt }),
    agent("other-workspace", { workspaceId: "other" }),
    child("one-child", "one"),
    child("two-child", "two"),
    child("one-child-elsewhere", "one", { workspaceId: "other" }),
    child("orphan", "other-workspace"),
    child("closed-child", "closed"),
  ];
  const paseo = {
    workspaces: { ref: () => ({ refresh: async () => ({ workspaceDirectory: cwd }) }) },
    agents: { list: async () => ({ entries: entries.map((agent) => ({ agent })), pageInfo: { nextCursor: null } }) },
  } as unknown as HostPaseoApi;
  const scopes = new Set<string | undefined>();
  const getState = async () => getWorkspaceTeamStateRpc.output.parse(await handleWorkspaceTeamState(
    { workspaceId: "workspace" }, paseo, DEFAULT_TEAM_SETTINGS, homeDir, async (directory) => {
      scopes.add(directory);
      return [];
    },
  ));
  const multiple = await getState();
  assert.equal(multiple.cwd, cwd);
  assert.equal(multiple.activeCommanderId, null);
  assert.deepEqual(multiple.sessionMemberOverrides, {});
  assert.deepEqual(scopes, new Set([cwd, `${cwd}/alt`]));
  const view = (id: string) => multiple.agents.find(({ agentId }) => agentId === id);
  assert.equal(view("one-child")?.syncStatus, "update-in-place");
  assert.equal(view("one-child")?.targetProviderModel, "codex/parent-one-model");
  assert.equal(view("two-child")?.syncStatus, "replace-provider");
  assert.equal(view("two-child")?.targetProviderModel, "claude/parent-two-model");
  assert.equal(view("orphan")?.syncStatus, undefined);
  assert.equal(view("closed-child")?.syncStatus, undefined);
  assert.equal(view("one-child-elsewhere"), undefined);
  assert.equal(view("archived"), undefined);
  entries[1] = agent("two", { status: "closed" });
  const unique = await getState();
  assert.equal(unique.activeCommanderId, "one");
  assert.deepEqual(unique.sessionMemberOverrides, featureOverrides);
});

test("agent panel prefers the session directory and accepts an explicit cwd override", async () => {
  const agentCwd = `${cwd}/excluded/place`;
  const paseo = {
    workspaces: { ref: () => ({ refresh: async () => ({ workspaceDirectory: cwd }) }) },
    agents: {
      list: async () => ({ entries: [], pageInfo: { nextCursor: null } }),
      ref: () => ({ refresh: async () => ({ agent: { id: agentId, workspaceId: "workspace", cwd: agentCwd } }) }),
    },
  } as unknown as HostPaseoApi;
  const values = parseTeamSettings({ excludedDirectories: [`${cwd}/excluded`] });
  const input = { workspaceId: "workspace", agentId };
  const panel = await handleWorkspaceTeamState(input, paseo, values, homeDir);
  assert.equal(panel.cwd, agentCwd);
  assert.equal(panel.effectiveEnabled, false);
  assert.equal(panel.decisionSource, "excluded-directory");
  assert.equal(panel.activeCommanderId, undefined);
  assert.equal((await handleWorkspaceTeamState({ ...input, cwd }, paseo, values, homeDir)).effectiveEnabled, true);
  assert.equal((await handleWorkspaceTeamState({ workspaceId: "workspace" }, paseo, values, homeDir)).cwd, cwd);
});

test("registered clear RPC validates inputs, clears one or all and returns structured host errors", async () => {
  const handlers = new Map<string, (input: unknown, context: { paseo: HostPaseoApi }) => unknown>();
  const server = {
    handle: (rpc: { name: string }, handler: NonNullable<ReturnType<typeof handlers.get>>) => handlers.set(rpc.name, handler),
  } as unknown as Pick<PluginServerContext, "handle">;
  registerTeamRpcs(server, { ...settings, isReady: () => true }, homeDir);
  const frontend = { provider: "codex", model: "frontend-model" };
  let metadata = {
    retained: true,
    [METADATA_KEYS.memberOverrides]: { backend: { provider: "codex", model: "backend-model" }, frontend },
  } as NonNullable<HostAgent["metadata"]>;
  let failWrite = false;
  const paseo = { agents: { ref: (id: string) => ({
    refresh: async () => ({ agent: {
      id, cwd, workspaceId: "workspace", status: "idle", labels: id === "child" ? { [PARENT_AGENT_ID_LABEL]: agentId } : {}, metadata,
    } }),
    setMetadata: async (patch: typeof metadata) => {
      if (failWrite) throw new Error("write failed");
      metadata = { ...metadata, ...patch };
    },
  }) } } as unknown as HostPaseoApi;
  const clear = async (input: unknown) => clearSessionOverridesRpc.output.parse(
    await handlers.get(clearSessionOverridesRpc.name)!(clearSessionOverridesRpc.input.parse(input), { paseo }),
  );
  assert.equal(clearSessionOverridesRpc.input.safeParse({ agentId: "" }).success, false);
  assert.equal(clearSessionOverridesRpc.input.safeParse({ agentId, roleId: "  " }).success, false);
  assert.equal((await clear({ agentId })).ok, false);
  assert.equal((await clear({ agentId: "child", clearAll: true })).ok, false);
  assert.deepEqual(await clear({ agentId, roleId: " BACKEND " }), { ok: true, sessionMemberOverrides: { frontend }, error: null });
  assert.deepEqual(metadata, { retained: true, [METADATA_KEYS.memberOverrides]: { frontend } });
  failWrite = true;
  assert.match((await clear({ agentId, clearAll: true })).error ?? "", /write failed/);
  failWrite = false;
  assert.deepEqual(await clear({ agentId, clearAll: true }), { ok: true, sessionMemberOverrides: {}, error: null });
  assert.deepEqual(metadata, { retained: true, [METADATA_KEYS.memberOverrides]: null });
});

test("a cache miss waits for settings, refreshes the session once, and uses its directory for the catalog", async () => {
  const calls: string[] = [];
  const history = createRosterHistory();
  history.record(agentId, { startedAtMs: Date.parse(recordedAt), completedAtMs: Date.parse(recordedAt), snapshot: savedSnapshot });
  const paseo = {
    agents: {
      ref: (id: string) => {
        assert.equal(id, agentId);
        return { refresh: async () => {
          calls.push("refresh");
          return { agent: {
            id, cwd, workspaceId: "workspace", provider: "codex", labels: {},
            metadata: { [METADATA_KEYS.teamEnabled]: false },
          } };
        } };
      },
      list: async () => ({ entries: [], pageInfo: { nextCursor: null } }),
    },
  } as unknown as HostPaseoApi;
  const result = await handleRosterCallDetail(
    { agentId, callId: "old-call", timestamp: "2026-12-01T11:00:00.000Z" },
    paseo, {
      waitReady: async () => { calls.push("ready"); },
      getSettings: () => { calls.push("read"); return DEFAULT_TEAM_SETTINGS; },
    }, homeDir, {
      bind: () => { calls.push("bind"); },
      ensureFresh: async (_paseo, options) => {
        calls.push("catalog");
        assert.equal(options?.cwd, cwd);
        return [];
      },
    }, history,
  );
  assert.deepEqual(calls, ["ready", "read", "refresh", "bind", "catalog"]);
  assert.equal(result.found, true);
  assert.equal(result.source, "live-fallback");
  assert.equal(result.error, null);
  assert.ok(result.recordedAt && Number.isFinite(Date.parse(result.recordedAt)));
  assert.equal(result.snapshot?.enabled, false);
  assert.equal(result.snapshot?.source, "agent-metadata");
  assert.notEqual(result.snapshot?.presetId, savedSnapshot.presetId);
  assert.equal(history.findMatch(agentId, { callId: "old-call" }), null);
});

test("missing agents and host refresh errors return data-level failures", async () => {
  const noResult = { found: false, source: null, recordedAt: null, snapshot: null };
  const missing = {
    agents: { ref: () => ({ refresh: async () => null }) },
  } as unknown as HostPaseoApi;
  const failed = {
    agents: { ref: () => ({ refresh: async () => { throw new Error("Refresh failed"); } }) },
  } as unknown as HostPaseoApi;
  assert.deepEqual(await handleRosterCallDetail({ agentId }, missing, settings, homeDir),
    { ...noResult, error: `Agent ${agentId} was not found.` });
  assert.deepEqual(await handleRosterCallDetail({ agentId }, failed, settings, homeDir),
    { ...noResult, error: "Refresh failed" });
});
