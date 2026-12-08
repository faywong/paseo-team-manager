import {
  AUTO_PROVIDER,
  getMemberMaxConcurrency,
  getMemberModelSpecs,
  hasAutoModelOverride,
  type FeatureValue,
  type TeamMember,
  type TeamPreset,
} from "./settings.ts";
import type {
  ProviderCatalogControl,
  ProviderCatalogEntry,
  ProviderCatalogModel,
  ResolvedMemberSummary,
  ResolvedModelSpec,
} from "./contracts.ts";

export type MemberResolutionStatus = "explicit" | "auto-matched" | "fallback-host" | "fallback-caller" | "unresolved";
export { evaluateSubagentSync } from "./team-sync.ts";

export interface ResolvedTeamMember<Configured extends TeamMember = TeamMember> {
  member: TeamMember & { additionalModels: ResolvedModelSpec[]; maxConcurrency: number };
  configured: Configured;
  resolvedPool: ResolvedModelSpec[];
  status: MemberResolutionStatus;
  fallbackReason: string | null;
}

interface PreferredPoolTarget {
  provider: string;
  modelIds: string[];
  thinkingIds: string[];
  allowHighCost?: boolean;
}

interface RolePreferences {
  providers: string[];
  preferredPoolTargets?: PreferredPoolTarget[];
  modelIds: string[];
  thinkingIds: string[];
}

const ROLE_ALIASES: Record<string, string> = {
  ui: "frontend",
  design: "frontend",
  architect: "advisor",
  consultant: "advisor",
  "second-opinion": "advisor",
  ops: "devops",
  sre: "devops",
  deploy: "devops",
  release: "devops",
  infra: "devops",
  review: "reviewer",
  audit: "reviewer",
  research: "explorer",
  recon: "explorer",
};

const ROLE_PREFERENCES: Record<string, RolePreferences> = {
  backend: {
    providers: ["codex", "claude", "antigravity"],
    modelIds: ["auto/gpt-6.2-sol"],
    thinkingIds: ["xhigh", "high", "medium"],
  },
  frontend: {
    providers: ["antigravity", "claude", "codex"],
    modelIds: ["gemini-4-neon", "gemini-4-carbon"],
    thinkingIds: ["high", "medium"],
  },
  advisor: {
    providers: ["antigravity", "codex", "claude"],
    preferredPoolTargets: [
      { provider: "antigravity", modelIds: ["gemini-4-carbon"], thinkingIds: ["high", "medium"] },
      { provider: "codex", modelIds: ["auto/gpt-6.2-astra"], thinkingIds: ["xhigh", "high"], allowHighCost: true },
    ],
    modelIds: ["gemini-4-carbon", "gemini-4-neon", "auto/gpt-6.2-sol"],
    thinkingIds: ["xhigh", "high", "medium"],
  },
  devops: {
    providers: ["codex", "claude", "antigravity"],
    modelIds: ["auto/gpt-6.2-sol"],
    thinkingIds: ["xhigh", "high", "medium"],
  },
  reviewer: {
    providers: ["codex", "claude", "antigravity"],
    modelIds: ["auto/gpt-6.2-sol"],
    thinkingIds: ["xhigh", "high", "medium"],
  },
  explorer: {
    providers: ["antigravity", "claude", "codex"],
    modelIds: ["gemini-4-hydrogen", "gemini-4-argon", "auto/gpt-6-luna", "auto/gpt-6.1-terra", "auto/gpt-6.2-sol"],
    thinkingIds: ["medium", "low", "high"],
  },
};

const DEFAULT_PREFERENCES: RolePreferences = {
  providers: ["codex", "claude", "antigravity"],
  modelIds: [],
  thinkingIds: ["xhigh", "high", "medium"],
};
const RETIRED_FLASH_MODEL = /gemini-3\.8-flash/i;

export function isHighCostModelId(modelId: string): boolean {
  return /(astra|fable)/i.test(modelId);
}

function canonicalProvider(provider: string): string {
  return provider.trim().toLowerCase();
}

export function isAntigravityNativeModel(model: Pick<ProviderCatalogModel, "id">): boolean {
  return /gemini/i.test(model.id) && !RETIRED_FLASH_MODEL.test(model.id) && !/claude/i.test(model.id);
}

function selectableModels(entry: ProviderCatalogEntry): ProviderCatalogModel[] {
  return entry.models.filter((model) => model.isSelectable !== false);
}

export function pickCatalogDefaultModel<Model extends Pick<ProviderCatalogModel, "id" | "isSelectable" | "isDefault">>(
  entry: { provider: string; models?: readonly Model[] } | undefined,
  { preferredIds = [], excludeHighCost = false }: { preferredIds?: readonly string[]; excludeHighCost?: boolean } = {},
): Model | undefined {
  if (!entry) return;
  const antigravity = canonicalProvider(entry.provider) === "antigravity";
  const pool = (entry.models ?? []).filter((model) =>
    model.isSelectable !== false && !RETIRED_FLASH_MODEL.test(model.id) &&
    (!antigravity || isAntigravityNativeModel(model)) && (!excludeHighCost || !isHighCostModelId(model.id)));
  for (const preferredId of preferredIds) {
    const match = pool.find((model) => model.id === preferredId);
    if (match) return match;
  }
  return pool.find((model) => model.isDefault) ?? pool[0];
}

export function getCatalogControlDefaults(
  spec: Pick<ResolvedModelSpec, "provider" | "model">,
  providers: readonly ProviderCatalogEntry[],
): Readonly<Record<string, FeatureValue>> | undefined {
  const entry = providers.find((item) => isReady(item) && canonicalProvider(item.provider) === canonicalProvider(spec.provider));
  if (!entry || pickCatalogDefaultModel(entry)?.id !== spec.model) return;
  return Object.fromEntries(entry.controls.flatMap(({ key, defaultValue }) =>
    defaultValue === undefined ? [] : [[key, defaultValue] as const]));
}

function chooseOption(options: readonly { id: string; isDefault?: boolean }[], preferred: readonly string[], fallback: string): string {
  for (const id of preferred) if (options.some((option) => option.id === id)) return id;
  return options.find((option) => option.isDefault)?.id ?? options[0]?.id ?? fallback;
}

function hasDefaultServiceTier(controls: readonly ProviderCatalogControl[]): boolean {
  return controls.some((control) => control.type === "select" && control.key === "service_tier" && control.choices.some((choice) => choice.value === "default"));
}

function isReady(entry: ProviderCatalogEntry): boolean {
  return entry.enabled && entry.status === "ready";
}

function chooseEntry(preferences: RolePreferences, providers: readonly ProviderCatalogEntry[]): ProviderCatalogEntry | null {
  const available = providers.filter((entry) => isReady(entry) &&
    pickCatalogDefaultModel(entry, { excludeHighCost: true }) !== undefined);
  for (const preferredProvider of preferences.providers) {
    const entry = available.find((candidate) => canonicalProvider(candidate.provider) === preferredProvider);
    if (entry) return entry;
  }
  return available[0] ?? null;
}

function canonicalRole(roleId: string): string {
  const key = roleId.trim().toLowerCase();
  return ROLE_ALIASES[key] ?? key;
}

function resolveCatalogModel(entry: ProviderCatalogEntry, model: ProviderCatalogModel, thinkingIds: readonly string[]): ResolvedModelSpec {
  return {
    provider: entry.provider,
    model: model.id,
    thinkingOptionId: chooseOption(model.thinkingOptions, thinkingIds, model.defaultThinkingOptionId ?? ""),
    modeId: "",
    features: hasDefaultServiceTier(entry.controls) ? { service_tier: "default" } : {},
  };
}

function resolvePreferredPool(member: TeamMember, providers: readonly ProviderCatalogEntry[]): ResolvedModelSpec[] {
  const targets = ROLE_PREFERENCES[canonicalRole(member.roleId)]?.preferredPoolTargets ?? [];
  const pool: ResolvedModelSpec[] = [];
  for (const target of targets) {
    const entry = providers.find((candidate) => canonicalProvider(candidate.provider) === target.provider && isReady(candidate));
    if (!entry) continue;
    const models = selectableModels(entry);
    for (const id of target.modelIds) {
      const model = models.find((candidate) => candidate.id === id);
      if (!model || (!target.allowHighCost && isHighCostModelId(model.id))) continue;
      const thinkingIds = member.thinkingOptionId ? [member.thinkingOptionId, ...target.thinkingIds] : target.thinkingIds;
      pool.push(resolveCatalogModel(entry, model, thinkingIds));
      break;
    }
    if (pool.length > 0 && hasAutoModelOverride(member)) break;
  }
  return pool;
}

export function resolveRoleFromCatalog(
  roleId: string,
  providers: readonly ProviderCatalogEntry[],
  options: { preferredThinking?: string } = {},
): ResolvedModelSpec | null {
  const role = canonicalRole(roleId);
  const preferences = ROLE_PREFERENCES[role] ?? DEFAULT_PREFERENCES;
  const entry = chooseEntry(preferences, providers);
  if (!entry) return null;
  const modelIds = canonicalProvider(entry.provider) === "claude" && role === "explorer"
    ? ["claude-haiku", ...preferences.modelIds]
    : preferences.modelIds;
  const model = pickCatalogDefaultModel(entry, { preferredIds: modelIds, excludeHighCost: true });
  if (!model) return null;
  return resolveCatalogModel(entry, model, options.preferredThinking ? [options.preferredThinking, ...preferences.thinkingIds] : preferences.thinkingIds);
}

function sanitizeExplicitFeatures(features: ResolvedModelSpec["features"], entry: ProviderCatalogEntry, modelId: string) {
  // The controls belong to the model the catalog queried.
  if (pickCatalogDefaultModel(entry)?.id !== modelId) return features;
  return Object.fromEntries(Object.entries(features).filter(([key, value]) => {
    const control = entry.controls.find((item) => item.key === key);
    if (!control) return true;
    return control.type === "toggle" ? typeof value === "boolean" : control.choices.some((choice) => choice.value === value);
  }));
}

function resolveExplicitModel(spec: ResolvedModelSpec, providers: readonly ProviderCatalogEntry[]): ResolvedModelSpec | null {
  if (providers.length === 0) return spec;
  const entry = providers.find((candidate) => canonicalProvider(candidate.provider) === canonicalProvider(spec.provider) && isReady(candidate));
  if (!entry) return null;
  const model = selectableModels(entry).find(({ id }) => id === spec.model);
  if (!model && entry.models.length > 0) return null;
  const validThinking = !model || model.defaultThinkingOptionId === spec.thinkingOptionId ||
    model.thinkingOptions.some(({ id }) => id === spec.thinkingOptionId);
  return {
    ...spec,
    provider: entry.provider,
    thinkingOptionId: validThinking ? spec.thinkingOptionId : "",
    modeId: entry.modes.some(({ id }) => id === spec.modeId) ? spec.modeId : "",
    features: sanitizeExplicitFeatures(spec.features, entry, spec.model),
  };
}

export function resolveTeamMember<Configured extends TeamMember>(
  member: Configured,
  providers: readonly ProviderCatalogEntry[],
  fallbackProvider?: string | null,
): ResolvedTeamMember<Configured> {
  function withPool(
    resolvedPool: ResolvedModelSpec[],
    status: MemberResolutionStatus,
    fallbackReason: string | null = null,
    fallback?: Partial<ResolvedModelSpec>,
  ): ResolvedTeamMember<Configured> {
    return {
      member: {
        ...member, ...(resolvedPool[0] ?? fallback),
        additionalModels: resolvedPool.slice(1), maxConcurrency: getMemberMaxConcurrency(member),
      },
      configured: member,
      resolvedPool,
      status,
      fallbackReason,
    };
  }

  const options = { preferredThinking: member.thinkingOptionId || undefined };
  const callerProvider = fallbackProvider?.trim();
  if (canonicalProvider(member.provider) === AUTO_PROVIDER) {
    const pool = resolvePreferredPool(member, providers);
    if (pool.length) return withPool(pool, "auto-matched");
    const resolved = resolveRoleFromCatalog(member.roleId, providers, options);
    if (resolved) return withPool([resolved], "auto-matched");
    if (callerProvider) {
      return withPool([], "fallback-caller",
        `No ready catalog model matched role ${member.roleId}. Select an available model for the caller provider ${callerProvider}.`,
        { provider: callerProvider, model: "", thinkingOptionId: "", modeId: "", features: {} });
    }
    return withPool([], "unresolved", `No ready provider model matched role ${member.roleId}.`, { modeId: "" });
  }

  const readyPool = getMemberModelSpecs(member).map((spec) => resolveExplicitModel(spec, providers)).filter((spec) => spec !== null);
  if (readyPool.length > 0) return withPool(readyPool, "explicit");
  const entry = providers.find((candidate) => canonicalProvider(candidate.provider) === canonicalProvider(member.provider) && isReady(candidate));
  const sameProvider = entry ? resolveRoleFromCatalog(member.roleId, [entry], options) : null;
  const resolved = sameProvider ?? resolveRoleFromCatalog(member.roleId, providers, options);
  if (resolved) {
    return withPool([resolved], "fallback-host", sameProvider
      ? `Configured model ${member.model} is unavailable in provider ${member.provider}. Selected an available model from the same provider.`
      : `No configured model is available. Selected an available provider and model from the host catalog.`);
  }
  if (callerProvider) {
    return withPool([], "fallback-caller",
      `No configured model or host catalog fallback is available. Select an available model for the caller provider ${callerProvider}.`,
      { provider: callerProvider, model: "", thinkingOptionId: "", modeId: "", features: {} });
  }
  return withPool([], "unresolved", `Configured provider ${member.provider} and model ${member.model} are unavailable.`, { modeId: "" });
}

export function resolvePresetMembers(
  preset: TeamPreset,
  providers: readonly ProviderCatalogEntry[],
  fallbackProvider?: string | null,
) {
  return { preset, resolved: preset.members.map((member) => resolveTeamMember(member, providers, fallbackProvider)) };
}

export function summarizeResolvedMember(resolved: ResolvedTeamMember, overriddenInSession = false): ResolvedMemberSummary {
  return {
    memberId: resolved.configured.id,
    roleId: resolved.configured.roleId,
    status: resolved.status,
    configuredProvider: resolved.configured.provider,
    configuredModel: resolved.configured.model,
    provider: resolved.member.provider,
    model: resolved.member.model,
    thinkingOptionId: resolved.member.thinkingOptionId,
    modeId: resolved.member.modeId,
    features: resolved.member.features,
    poolModels: resolved.resolvedPool,
    maxConcurrency: getMemberMaxConcurrency(resolved.configured),
    fallbackReason: resolved.fallbackReason,
    overriddenInSession,
  };
}
