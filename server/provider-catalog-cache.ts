import type { ProviderCatalogEntry, ProviderCatalogOutput } from "../shared/contracts.ts";
import { normalizeDirectoryPath } from "../shared/settings.ts";
import { fetchProviderCatalogSnapshot } from "./rpc.ts";
import type { HostPaseoApi } from "./paseo-types.ts";

type CatalogSnapshot = Pick<ProviderCatalogOutput, "fetchedAt" | "providers">;
type CatalogRequest = { epoch: number; forceRefresh: boolean; promise: Promise<CatalogSnapshot> };
type CatalogEntry = {
  snapshot?: CatalogSnapshot;
  snapshotEpoch?: number;
  pending?: CatalogRequest;
};

export interface ProviderCatalogCache {
  getCachedProviders(cwd?: string): readonly ProviderCatalogEntry[];
  refresh(paseo: HostPaseoApi, options?: { cwd?: string; forceRefresh?: boolean }): Promise<CatalogSnapshot>;
  ensureFresh(paseo: HostPaseoApi, options?: { cwd?: string; timeoutMs?: number }): Promise<readonly ProviderCatalogEntry[]>;
  bind(paseo: HostPaseoApi): void;
  dispose(): void;
}

export function createProviderCatalogCache(homeDir = "/"): ProviderCatalogCache {
  const entries = new Map<string, CatalogEntry>();
  let epoch = 0;
  let unsubscribe: (() => void) | null = null;

  const normalizeCwd = (cwd?: string) => cwd ? normalizeDirectoryPath(cwd, homeDir) || undefined : undefined;
  const getCachedProviders = (cwd?: string) => entries.get(normalizeCwd(cwd) ?? "*")?.snapshot?.providers ?? [];

  function bind(paseo: HostPaseoApi): void {
    if (unsubscribe || typeof paseo.providers?.subscribe !== "function") return;
    unsubscribe = paseo.providers.subscribe(() => { epoch++; });
  }

  async function refresh(paseo: HostPaseoApi, { cwd, forceRefresh = false }: { cwd?: string; forceRefresh?: boolean } = {}) {
    bind(paseo);
    const directory = normalizeCwd(cwd);
    const key = directory ?? "*";
    const entry = entries.get(key) ?? {};
    entries.delete(key);
    entries.set(key, entry);
    if (entries.size > 32) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
    }

    if (entry.pending?.epoch === epoch && (!forceRefresh || entry.pending.forceRefresh)) return entry.pending.promise;
    if (!forceRefresh && entry.snapshot && entry.snapshotEpoch === epoch) return entry.snapshot;

    const startEpoch = epoch;
    const promise = fetchProviderCatalogSnapshot(paseo, { cwd: directory, refresh: forceRefresh, homeDir })
      .then((snapshot) => {
        if (epoch === startEpoch && entries.get(key) === entry && entry.pending?.promise === promise) {
          entry.snapshot = snapshot;
          entry.snapshotEpoch = startEpoch;
        }
        return snapshot;
      })
      .finally(() => {
        if (entry.pending?.promise === promise) entry.pending = undefined;
      });
    entry.pending = { epoch: startEpoch, forceRefresh, promise };
    return promise;
  }

  return {
    getCachedProviders,
    refresh,
    async ensureFresh(paseo, { cwd, timeoutMs = 2000 } = {}) {
      const pending = refresh(paseo, { cwd }).then(({ providers }) => providers, () => getCachedProviders(cwd));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<readonly ProviderCatalogEntry[]>((resolve) => {
        timer = setTimeout(() => resolve(getCachedProviders(cwd)), timeoutMs);
      });
      try {
        return await Promise.race([pending, timeout]);
      } finally {
        clearTimeout(timer);
      }
    },
    bind,
    dispose() {
      epoch++;
      entries.clear();
      const remove = unsubscribe;
      unsubscribe = null;
      remove?.();
    },
  };
}
