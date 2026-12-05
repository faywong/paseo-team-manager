import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeMemberConfigFingerprint, computeTeamSyncFingerprint, createDefaultPresets, filterActiveSessionMemberOverrides,
  getMemberMaxConcurrency, MAX_MEMBER_CONCURRENCY, migrateTeamSettings, parseTeamSettings, TeamMemberSchema, TeamPresetSchema,
  type SessionMemberOverridesMap,
} from "../settings.ts";

const [preset] = createDefaultPresets();
const [backend, frontend] = preset.members;

test("member concurrency defaults to one and the schema accepts only integers from one to six", () => {
  assert.equal(MAX_MEMBER_CONCURRENCY, 6);
  assert.equal(TeamMemberSchema.parse({ ...backend, maxConcurrency: undefined }).maxConcurrency, 1);
  for (const maxConcurrency of [1, 2, 3, 4, 5, 6]) {
    assert.equal(TeamMemberSchema.parse({ ...backend, maxConcurrency }).maxConcurrency, maxConcurrency);
  }
  for (const maxConcurrency of [0, 7, 1.5]) {
    assert.equal(TeamMemberSchema.safeParse({ ...backend, maxConcurrency }).success, false);
  }
  assert.equal(getMemberMaxConcurrency({}), 1);
  assert.equal(getMemberMaxConcurrency({ maxConcurrency: 0 }), 1);
  assert.equal(getMemberMaxConcurrency({ maxConcurrency: 2.9 }), 2);
  assert.equal(getMemberMaxConcurrency({ maxConcurrency: 12 }), MAX_MEMBER_CONCURRENCY);
  assert.equal(getMemberMaxConcurrency({ maxConcurrency: Number.NaN }), 1);
});

test("v6 migration repairs case-insensitive role duplicates without claiming reserved suffixes", () => {
  const longRole = "b".repeat(48);
  const original = { presets: [{ ...preset, members: [
    backend,
    { ...frontend, roleId: "  BACKEND  " },
    { ...backend, id: "reserved", roleId: "Backend-2" },
    { ...backend, id: "long-1", roleId: longRole },
    { ...backend, id: "long-2", roleId: longRole.toUpperCase() },
  ] }] };
  const invalid = TeamPresetSchema.safeParse(original.presets[0]);
  assert.equal(invalid.success, false);
  if (!invalid.success) {
    assert.deepEqual(invalid.error.issues.map(({ message, path }) => ({ message, path })), [1, 4].map((index) => ({
      message: "Duplicate team member roleId.", path: ["members", index, "roleId"],
    })));
  }
  const saved = structuredClone(original);
  const migrated = migrateTeamSettings(original, 5);
  assert.deepEqual(parseTeamSettings(migrated).presets[0].members.map(({ roleId }) => roleId),
    ["backend", "backend-3", "Backend-2", longRole, `${longRole.slice(0, 46)}-2`]);
  assert.deepEqual(original, saved);
  assert.strictEqual(migrateTeamSettings(migrated, 5), migrated);
});

test("v5 migration fills saved members with one while new built-in defaults opt into parallelism", () => {
  const makeLegacyMember = ({ maxConcurrency: _maxConcurrency, ...member }: typeof backend) => member;
  const members = preset.members.map(makeLegacyMember);
  const original = { presets: [{ ...preset, members }, { ...preset, id: "custom", members: [
    { ...members[0], maxConcurrency: 4 }, members[1],
  ] }] };
  const migrated = migrateTeamSettings(original, 5);
  assert.deepEqual(migrated, { presets: [
    { ...original.presets[0], members: members.map((member) => ({ ...member, maxConcurrency: 1 })) },
    { ...original.presets[1], members: [original.presets[1].members[0], { ...members[1], maxConcurrency: 1 }] },
  ] });
  assert.ok(members.every((member) => !Object.hasOwn(member, "maxConcurrency")));
  assert.strictEqual(migrateTeamSettings(migrated, 5), migrated);
  assert.deepEqual(parseTeamSettings(migrateTeamSettings({}, 5)).presets[0].members.map(getMemberMaxConcurrency), [1, 1, 1, 1, 1, 1]);
  assert.deepEqual(parseTeamSettings({}).presets[0].members.map(({ roleId, maxConcurrency }) => [roleId, maxConcurrency]), [
    ["backend", 2], ["frontend", 2], ["advisor", 2], ["reviewer", 2], ["qa", 1], ["explorer", 3],
  ]);
});

test("capacity changes the team sync fingerprint and preserves model fingerprints and overrides", () => {
  const primary = { ...backend, provider: "codex", model: "one" };
  const additionalModels = [{ provider: "claude", model: "two", modeId: "", thinkingOptionId: "", features: {} }];
  const primaryFingerprint = '{"provider":"codex","model":"one","thinkingOptionId":"","modeId":"","features":{}';
  const samples = [
    [primary, `${primaryFingerprint}}`],
    [{ ...primary, additionalModels }, `${primaryFingerprint},"additionalModels":[{"provider":"claude","model":"two","thinkingOptionId":"","modeId":"","features":{}}]}`],
  ] as const;
  for (const [member, expectedFingerprint] of samples) {
    const { maxConcurrency: _maxConcurrency, ...legacy } = member;
    const oldSettings = { presets: [{ ...preset, members: [legacy] }] };
    const upgraded = parseTeamSettings(migrateTeamSettings(oldSettings, 5));
    const latest = parseTeamSettings({ presets: [{ ...preset, members: [{ ...member, maxConcurrency: 5 }] }] });
    const fingerprint = computeMemberConfigFingerprint(legacy);
    assert.equal(fingerprint, expectedFingerprint);
    assert.notEqual(computeTeamSyncFingerprint(upgraded), computeTeamSyncFingerprint(latest));
    const overrides: SessionMemberOverridesMap = { backend: { provider: "codex", model: "session", baseFingerprint: fingerprint } };
    for (const { presets: [parsed] } of [upgraded, latest]) {
      assert.equal(computeMemberConfigFingerprint(parsed.members[0]), fingerprint);
      assert.deepEqual(filterActiveSessionMemberOverrides(parsed, overrides).active, overrides);
    }
  }
});
