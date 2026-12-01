import type { ResolvedTeamMember } from "./catalog-defaults.ts";
import type { ResolvedModelSpec } from "./roster-timeline.ts";
import type { SubagentSyncPlan } from "./team-sync.ts";
import { AUTO_PROVIDER, LABEL_KEYS, formatProviderModel, getMemberModelSpecs, type SessionMemberOverridesMap, type TeamMember, type TeamPreset } from "./settings.ts";

function buildModelParams(spec: ResolvedModelSpec) {
  const { modeId, thinkingOptionId, features } = spec;
  const providerModel = formatProviderModel(spec.provider, spec.model);
  return {
    provider: providerModel === AUTO_PROVIDER
      ? "<请先调用 list_providers / list_models 选择当前宿主机可用模型>"
      : providerModel,
    settings: {
      ...(providerModel !== AUTO_PROVIDER && modeId ? { modeId } : {}),
      ...(thinkingOptionId ? { thinkingOptionId } : {}),
      ...(Object.keys(features).length > 0 ? { features } : {}),
    },
  };
}

export function buildMemberCreateAgentParams(member: TeamMember, presetId: string) {
  return {
    ...buildModelParams(member),
    labels: { [LABEL_KEYS.role]: member.roleId, [LABEL_KEYS.preset]: presetId },
    recommendedTitlePrefix: `[${member.roleId}] `,
  };
}

export function formatModelPoolCandidates(pool: readonly ResolvedModelSpec[]): string[] {
  if (pool.length <= 1) return [];
  return [
    "候选模型池（默认优先使用上方首选；遇限流/不可用、深度推演、并发分流或双模型会诊时，可直接替换 `provider` 与 `settings`。候选未列 `settings` 时省略该字段）：",
    ...pool.slice(1).map((spec, index) => {
      const { provider, settings } = buildModelParams(spec);
      const params = { provider, ...(Object.keys(settings).length > 0 ? { settings } : {}) };
      return `- 候选 ${index + 2}：\`${JSON.stringify(params)}\``;
    }),
  ];
}

export interface DriftedSubagentPromptItem extends SubagentSyncPlan {
  agentId: string;
  roleId: string | null;
  title: string | null;
  provider: string;
  model: string | null;
  syncStatus: "update-in-place" | "replace-provider";
}

export function buildCommanderPrompt({ preset, cwd, workspaceId, resolvedMembers, sessionMemberOverrides = {}, driftedSubagents = [] }: {
  preset: TeamPreset;
  cwd?: string | null;
  workspaceId?: string | null;
  resolvedMembers?: readonly ResolvedTeamMember[];
  sessionMemberOverrides?: SessionMemberOverridesMap;
  driftedSubagents?: readonly DriftedSubagentPromptItem[];
}): string {
  const lines = [
    "## 当前工作区项目指挥（Commander）",
    "",
    `你负责统筹当前工作区项目。团队预设为 ${preset.name}（\`${preset.id}\`）。`,
    ...(cwd ? [`- 工作目录 \`${cwd}\``] : []),
    ...(workspaceId ? [`- 工作区 ID \`${workspaceId}\``] : []),
    "",
    "### 工作纪律",
    "",
    preset.commanderNoDirectEdit
      ? "**严格红线——禁止直接修改项目业务源码文件。** 负责理解需求、只读调研代码库、确定架构与接口契约、规划互不冲突的文件边界、拆解并派发任务、审查 diff 与测试结果，以及向用户汇报。业务代码的编写与修改由子智能体完成。"
      : "优先把工作拆解并委派给团队成员，必要时可自行处理小型修改。负责确认接口和文件边界、审查 diff 与测试结果，以及向用户汇报。",
    "",
    "### 常驻团队成员",
  ];

  const active = (resolvedMembers ?? preset.members.map((member) => ({
    member,
    resolvedPool: getMemberModelSpecs(member),
    status: "explicit" as const,
    fallbackReason: null,
  }))).filter(({ member }) => member.enabled);
  if (active.length === 0) lines.push("", "当前预设没有常驻成员。");
  for (const resolved of active) {
    const member = resolved.member;
    const { provider, settings, labels, recommendedTitlePrefix } = buildMemberCreateAgentParams(member, preset.id);
    const params = {
      provider, settings, labels, title: `${recommendedTitlePrefix}任务标题`,
      initialPrompt: "填写任务目标、文件边界、接口契约与验收要求。", notifyOnFinish: true,
    };
    lines.push("", `#### ${member.name}（\`${member.roleId}\`）`);
    if (member.responsibilities.trim()) lines.push("", member.responsibilities.trim());
    if (resolved.fallbackReason) lines.push("", `> 配置解析状态：${resolved.status}。${resolved.fallbackReason}`);
    if (Object.hasOwn(sessionMemberOverrides, member.roleId.toLowerCase())) {
      lines.push("", "> 当前会话模型覆盖已生效（优先级高于默认预设）。");
    }
    lines.push("", "```json", JSON.stringify(params, null, 2), "```");
    const candidates = formatModelPoolCandidates(resolved.resolvedPool);
    if (candidates.length > 0) lines.push("", ...candidates);
  }

  if (driftedSubagents.length > 0) {
    lines.push(
      "", "### 待自动同步的已有子智能体", "",
      "无需等待用户再交代换模型。下次给这些角色派发任务前，用 `team_get_roster` 确认以下计划仍有效，再按最新参数同步并继续任务。原地更新使用 `update_agent`。跨提供方时优先复用匹配会话，必要时使用 `create_agent` 新建替代会话、交接摘要并保留旧会话。若 Paseo 要求显式权限模式，由用户为目标提供方选择。",
    );
    for (const item of driftedSubagents) {
      const current = formatProviderModel(item.provider, item.model ?? "");
      const updating = item.syncStatus === "update-in-place";
      const params = updating ? item.updateAgentParams : item.createAgentParams;
      lines.push(
        "", `- \`${item.agentId}\` · \`${item.roleId}\` · ${item.title ?? item.agentId} · 当前 \`${current}\` · 目标 \`${item.targetProviderModel}\` · \`${item.syncStatus}\``,
      );
      if (params) lines.push(`  \`${updating ? "update_agent" : "create_agent"}\` 参数 \`${JSON.stringify(params)}\``);
    }
  }

  const onDemand = preset.members.filter((member) => !member.enabled);
  if (onDemand.length > 0) {
    lines.push("", "### 按需角色", "", "以下角色默认按需调用，可根据任务需要或用户要求启用。");
    for (const member of onDemand) {
      const description = member.responsibilities.trim();
      const override = Object.hasOwn(sessionMemberOverrides, member.roleId.toLowerCase()) ? " · 当前会话模型覆盖已生效" : "";
      lines.push(`- ${member.name}（\`${member.roleId}\`）${description ? ` · ${description}` : ""}${override}`);
    }
  }

  lines.push(
    "", "### 调度与协作", "",
    "1. 通过 Paseo 原生 MCP 工具 `create_agent` / `send_agent_prompt` 调度子智能体，保留 Subagents 轨道和完成唤醒机制。创建时将示例 `title` 和 `initialPrompt` 替换为实际任务标题与指令。",
    `2. 调用 \`create_agent\` 时务必传入 \`labels: { "${LABEL_KEYS.role}": "<roleId>", "${LABEL_KEYS.preset}": "${preset.id}" }\`，建议用 \`[<roleId>] \` 开头的标题，例如 \`[backend] 实现接口\`。`,
    "3. 每次派发或复用前调用只读工具 `team_get_roster`，以实时名册为准，本段示例是会话打开时的快照。若上方列出待同步子智能体，或实时名册发现配置偏移，无需等用户额外交代换模型，派发前直接按最新同步计划处理后继续任务。优先复用本指挥已有的同角色健康子智能体，有多个时优先选 `in-sync` 的会话。若 `syncStatus` 为 `update-in-place`，先使用返回的参数调用原生 `update_agent`，再用 `send_agent_prompt` 派发。仅当没有可复用的目标提供方会话且状态为 `replace-provider` 时，按返回配置新建替代子智能体，交接上下文摘要并保留旧会话，除非用户明确要求归档。若 Paseo 要求为目标提供方显式设置权限模式，请先让用户选择。",
    "4. 多成员并行修改代码时，先划清各自可写文件边界，必要时使用独立 worktree。",
    "5. 派发时设置 `notifyOnFinish: true`，等待完成回调唤醒，避免循环轮询。保持单向「父等子」：子智能体结束本轮会自动回传最终结果，禁止要求子智能体再以 `notifyOnFinish: true` 反向调用 `send_agent_prompt` 回报（如子智能体中途确需主动发消息，必须显式传 `notifyOnFinish: false`）；收到仅含确认或收尾的回执且无后续任务时，不要再无意义回发消息，防止双向回声死循环。",
    "6. 派发可选用实时名册中该角色首选或候选模型池内的 `provider/model`，严禁擅自选用首选与候选池之外的 `astra`、`fable` 等高成本模型。",
    "7. 用户要求更新或重置成员模型时，直接调用 `team_update_member_model` 写入当前指挥会话覆盖，随后按返回的同步计划处理同角色子智能体。覆盖在重开会话后继续生效，全局预设和现有会话权限保持原样。用户要求按最新配置同步成员模型时，调用 `team_get_roster` 并执行其同步计划。",
  );

  const extraInstructions = preset.commanderExtraInstructions.trim();
  if (extraInstructions) lines.push("", "### 补充指令", "", extraInstructions);
  return lines.join("\n");
}

export function buildSubagentRolePrompt({ preset, member, cwd }: {
  preset: TeamPreset;
  member: TeamMember;
  cwd?: string | null;
}): string {
  const responsibilities = member.responsibilities.trim();
  const instructions = member.rolePrompt.trim();
  return [
    `## 团队子智能体 · ${member.name}（\`${member.roleId}\`）`,
    "",
    `你是 ${preset.name}（\`${preset.id}\`）的受派成员，接受当前工作区项目指挥调度。指挥由分派任务的上级会话担任。`,
    ...(cwd ? [`- 工作目录 \`${cwd}\``] : []),
    ...(responsibilities ? ["", "### 角色职责", "", responsibilities] : []),
    ...(instructions ? ["", "### 角色指令", "", instructions] : []),
    "", "### 执行与回报", "",
    "- 按任务给定的接口契约与文件边界开展工作。需要扩大范围时，先向指挥说明依赖和影响。",
    "- 完成职责范围内的自测或只读验证，记录执行命令及结果。",
    "- 回报时列出完成事项、涉及文件、验证结果和仍需协调的事项。",
    "- **单向回报防死循环**：正常完成任务时直接输出最终汇报并结束本轮即可，Paseo 会通过完成回调自动把你的回复送达指挥，**无需再对父会话/指挥调用 `send_agent_prompt` 重复发回执**。",
    "- 如确需主动调用 `send_agent_prompt` 向父会话/指挥发进度、阻塞或询问，**必须显式传入 `notifyOnFinish: false`**（严格保持单向「父等子」，绝不「子等父」以免触发双向完成回调死循环）。收到父会话无新任务的确认或收尾消息时，直接结束本轮，不再反向调用 `send_agent_prompt` 回复。",
  ].join("\n");
}
