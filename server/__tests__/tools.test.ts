import assert from "node:assert/strict";
import { test } from "node:test";
import { extractEmbeddedRosterOutput, RosterSnapshotSchema } from "../../shared/roster-timeline.ts";
import { DEFAULT_TEAM_SETTINGS, LABEL_KEYS, METADATA_KEYS, PARENT_AGENT_ID_LABEL } from "../../shared/settings.ts";
import type { HostPaseoApi } from "../paseo-types.ts";
import type { RosterHistory } from "../roster-history.ts";
import { createRosterTool, resolveAgentLiveRosterSnapshot } from "../tools.ts";

const homeDir = "/Users/tester";
const cwd = `${homeDir}/project`;
const commander = {
  id: "commander", workspaceId: "workspace", cwd, parentAgentId: null, provider: "codex", title: "Commander",
  metadata: { [METADATA_KEYS.teamEnabled]: false }, background: false,
};
const currentCommander = { ...commander, labels: {}, metadata: { [METADATA_KEYS.teamEnabled]: true } };
const child = {
  ...commander, id: "backend", title: null, model: null, status: "idle",
  labels: { [PARENT_AGENT_ID_LABEL]: commander.id, [LABEL_KEYS.role]: "backend" },
};

function createHost({ listError }: { listError?: string } = {}): HostPaseoApi {
  return {
    agents: {
      ref: (id: string) => ({ refresh: async () => id === commander.id ? { agent: currentCommander } : null }),
      list: async () => {
        if (listError) throw new Error(listError);
        return { entries: [{ agent: child }], pageInfo: { nextCursor: null } };
      },
    },
  } as unknown as HostPaseoApi;
}

test("roster tool records a schema-valid snapshot without changing the model-facing result", async () => {
  const paseo = createHost();
  const entries: Parameters<RosterHistory["record"]>[] = [];
  const tool = createRosterTool(() => DEFAULT_TEAM_SETTINGS, homeDir, undefined, {
    record: (...args) => { entries.push(args); },
  });
  const before = Date.now();
  const result = await tool.execute({}, { agent: commander, paseo, signal: new AbortController().signal });
  const after = Date.now();
  assert.deepEqual(Object.keys(result).sort(), ["structuredContent", "text"]);
  const output = result.structuredContent as { members: unknown[]; resolvedMembers: unknown[] };
  assert.deepEqual(output.members, output.resolvedMembers);
  assert.ok(output.members.every((member) => Object.hasOwn(member as object, "createAgentParams")));

  assert.equal(entries.length, 1);
  const [[agentId, { startedAtMs, completedAtMs, snapshot }]] = entries;
  assert.equal(agentId, commander.id);
  assert.ok(before <= startedAtMs && startedAtMs <= completedAtMs && completedAtMs <= after);
  assert.deepEqual(RosterSnapshotSchema.parse(snapshot), snapshot);
  assert.deepEqual(extractEmbeddedRosterOutput(result).snapshot, snapshot);
  assert.equal(snapshot.markdownText, result.text);
  assert.equal(snapshot.enabled, true);
  assert.equal(snapshot.agents[0].roleId, "backend");
  assert.deepEqual(await resolveAgentLiveRosterSnapshot(paseo, commander.id, DEFAULT_TEAM_SETTINGS, homeDir, []), snapshot);
});

test("live roster reports a missing agent or a degraded agent listing", async () => {
  const paseo = createHost({ listError: "List unavailable" });
  assert.equal(await resolveAgentLiveRosterSnapshot(paseo, "missing", DEFAULT_TEAM_SETTINGS, homeDir, []), null);
  const snapshot = await resolveAgentLiveRosterSnapshot(paseo, commander.id, DEFAULT_TEAM_SETTINGS, homeDir, []);
  assert.deepEqual(snapshot?.agents, []);
  assert.equal(snapshot?.agentListError, "List unavailable");
  assert.match(snapshot?.markdownText ?? "", /List unavailable/);
});

test("canceled roster executions leave no historical snapshot", async () => {
  const tool = createRosterTool(() => DEFAULT_TEAM_SETTINGS, homeDir, undefined, {
    record: () => assert.fail("canceled call was recorded"),
  });
  const controller = new AbortController();
  controller.abort();
  const result = await tool.execute({}, { agent: commander, paseo: createHost(), signal: controller.signal });
  assert.ok(result.text);
});
