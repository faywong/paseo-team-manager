import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { getRosterCallDetailRpc, previewCommanderPromptRpc, type RosterCallDetailInput } from "../../shared/contracts.ts";
import { RosterSnapshotSchema } from "../../shared/roster-timeline.ts";
import { DEFAULT_TEAM_SETTINGS, getMemberModelSpecs, METADATA_KEYS, TeamPresetSchema } from "../../shared/settings.ts";
import type { HostPaseoApi } from "../paseo-types.ts";
import { createRosterHistory } from "../roster-history.ts";
import { handlePreviewCommanderPrompt, handleRosterCallDetail, registerTeamRpcs } from "../rpc.ts";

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
    subscribe: () => () => {},
    dispose: async () => {},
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
