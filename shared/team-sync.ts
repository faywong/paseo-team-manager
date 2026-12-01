import type { ResolvedTeamMember } from "./catalog-defaults.ts";
import type { AgentSyncStatus } from "./contracts.ts";
import { buildMemberCreateAgentParams } from "./prompt-builder.ts";
import { AUTO_PROVIDER, formatProviderModel, type FeatureValue } from "./settings.ts";

interface SubagentSnapshot {
  agentId: string;
  roleId: string | null;
  provider: string;
  model: string | null;
  thinkingOptionId: string | null;
  effectiveThinkingOptionId?: string | null;
  options?: Readonly<Record<string, unknown>> | null;
}

interface SyncSettings {
  model?: string;
  thinkingOptionId?: string | null;
  features?: Record<string, FeatureValue>;
}

export interface SubagentSyncPlan {
  syncStatus: AgentSyncStatus;
  syncReason: string | null;
  targetProviderModel: string | null;
  updateAgentParams: { agentId: string; settings: SyncSettings } | null;
  createAgentParams: ReturnType<typeof buildMemberCreateAgentParams> | null;
}

export function evaluateSubagentSync(
  agent: SubagentSnapshot,
  target: ResolvedTeamMember | undefined,
  presetId: string,
): SubagentSyncPlan {
  const emptyPlan = { updateAgentParams: null, createAgentParams: null };
  const pool = target?.resolvedPool?.length ? target.resolvedPool
    : target && target.member.provider.trim().toLowerCase() !== AUTO_PROVIDER ? [target.member] : [];
  if (!target || target.status === "unresolved" || pool.length === 0) {
    return { ...emptyPlan, syncStatus: "unresolved", syncReason: target?.fallbackReason ?? "当前预设没有可用的角色目标配置。", targetProviderModel: null };
  }

  const provider = agent.provider.trim().toLowerCase();
  const sameProviderPool = pool.filter((spec) => spec.provider.trim().toLowerCase() === provider);
  const matched = sameProviderPool.find((spec) => spec.model === agent.model);
  const spec = matched ?? sameProviderPool[0] ?? pool[0];
  const targetProviderModel = formatProviderModel(spec.provider, spec.model);
  if (sameProviderPool.length === 0) {
    if (!spec.model) {
      return { ...emptyPlan, syncStatus: "unresolved", syncReason: "请先确认目标提供方的可用模型，再创建替代会话。", targetProviderModel: null };
    }
    return {
      ...emptyPlan,
      syncStatus: "replace-provider",
      syncReason: "提供方已变更，Paseo 无法原地切换。若目标提供方没有可复用的同角色会话，请新建替代会话，交接上下文摘要，并保留旧会话。若 Paseo 要求显式权限模式，请由用户为目标提供方选择。",
      targetProviderModel,
      createAgentParams: buildMemberCreateAgentParams({ ...target.member, ...spec, modeId: "" }, presetId),
    };
  }

  const settings: SyncSettings = {};
  if (!matched && spec.model) settings.model = spec.model;
  const thinking = matched && spec.thinkingOptionId
    ? agent.thinkingOptionId ?? agent.effectiveThinkingOptionId
    : agent.thinkingOptionId;
  if (spec.model && (spec.thinkingOptionId || null) !== (thinking || null)) {
    settings.thinkingOptionId = spec.thinkingOptionId || null;
  }
  if (agent.options) {
    const options = agent.options;
    const changed = Object.entries(spec.features).filter(([key, value]) => options[key] !== value);
    if (changed.length > 0) settings.features = Object.fromEntries(changed);
  }
  const changes = Object.keys(settings);
  if (changes.length === 0) return { ...emptyPlan, syncStatus: "in-sync", syncReason: null, targetProviderModel };
  return {
    ...emptyPlan,
    syncStatus: "update-in-place",
    syncReason: `可原地同步 ${changes.join("、")}，保留现有会话上下文。`,
    targetProviderModel,
    updateAgentParams: { agentId: agent.agentId, settings },
  };
}
