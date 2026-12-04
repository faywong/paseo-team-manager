import assert from "node:assert/strict";
import { test } from "node:test";
import { createProviderCatalogCache } from "../provider-catalog-cache.ts";
import type { HostPaseoApi } from "../paseo-types.ts";

type PaseoApi = HostPaseoApi;

function paseoFixture() {
  let snapshots = 0;
  let refreshes = 0;
  let listener: (() => void) | null = null;
  const paseo = {
    providers: {
      async snapshot() {
        snapshots += 1;
        return { generatedAt: `snapshot-${snapshots}`, entries: [] };
      },
      async refresh() {
        refreshes += 1;
        return { acknowledged: true };
      },
      subscribe(callback: () => void) {
        listener = callback;
        return () => { listener = null; };
      },
    },
  } as unknown as PaseoApi;
  return { paseo, counts: () => ({ snapshots, refreshes }), notify: () => listener?.() };
}

test("provider catalog cache reuses snapshots and refreshes on demand", async () => {
  const fixture = paseoFixture();
  const cache = createProviderCatalogCache("/home/tester");
  assert.deepEqual(cache.getCachedProviders(), []);
  await cache.ensureFresh(fixture.paseo, { cwd: "/repo" });
  assert.deepEqual(fixture.counts(), { snapshots: 1, refreshes: 0 });
  await cache.ensureFresh(fixture.paseo, { cwd: "/repo" });
  assert.deepEqual(fixture.counts(), { snapshots: 1, refreshes: 0 });
  await cache.refresh(fixture.paseo, { cwd: "/repo", forceRefresh: true });
  assert.deepEqual(fixture.counts(), { snapshots: 2, refreshes: 1 });
  cache.dispose();
});

test("provider catalog cache subscribes lazily, invalidates, and tolerates a slow host", async () => {
  const fixture = paseoFixture();
  const cache = createProviderCatalogCache();
  cache.bind(fixture.paseo);
  await cache.ensureFresh(fixture.paseo);
  assert.deepEqual(fixture.counts(), { snapshots: 1, refreshes: 0 });
  fixture.notify();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(fixture.counts(), { snapshots: 1, refreshes: 0 });
  await cache.ensureFresh(fixture.paseo);
  assert.deepEqual(fixture.counts(), { snapshots: 2, refreshes: 0 });
  cache.dispose();

  const slow = createProviderCatalogCache();
  const slowPaseo = { providers: { snapshot: () => new Promise<never>(() => {}) } } as unknown as PaseoApi;
  const started = Date.now();
  assert.deepEqual(await slow.ensureFresh(slowPaseo, { timeoutMs: 5 }), []);
  assert.ok(Date.now() - started < 500);
  slow.dispose();
});

function pendingCatalogFixture() {
  let listener: (() => void) | undefined;
  let forceRefreshes = 0;
  const requests: { cwd?: string; complete: (label: string) => void }[] = [];
  const paseo = {
    providers: {
      snapshot: ({ cwd }: { cwd?: string }) => new Promise((resolve) => {
        requests.push({ cwd, complete: (label) => resolve({
          generatedAt: label, entries: [{ provider: label, status: "ready" }],
        }) });
      }),
      refresh: async () => { forceRefreshes++; },
      subscribe(callback: () => void) {
        listener = callback;
        return () => { listener = undefined; };
      },
    },
  } as unknown as PaseoApi;
  return { paseo, requests, notify: () => listener?.(), forceRefreshes: () => forceRefreshes };
}

test("provider catalog isolates snapshots and work in flight by normalized cwd, including the default scope", async () => {
  const fixture = pendingCatalogFixture();
  const cache = createProviderCatalogCache("/home/tester");
  const first = cache.refresh(fixture.paseo, { cwd: "~/repo//" });
  const duplicate = cache.refresh(fixture.paseo, { cwd: "/home/tester/repo" });
  const other = cache.refresh(fixture.paseo, { cwd: "/other" });
  const unspecified = cache.refresh(fixture.paseo);
  assert.deepEqual(fixture.requests.map(({ cwd }) => cwd), ["/home/tester/repo", "/other", undefined]);
  fixture.requests[1].complete("other");
  fixture.requests[0].complete("repo");
  fixture.requests[2].complete("default");
  assert.deepEqual((await Promise.all([first, duplicate, other, unspecified])).map(({ fetchedAt }) => fetchedAt), ["repo", "repo", "other", "default"]);
  assert.deepEqual(cache.getCachedProviders("/other").map(({ provider }) => provider), ["other"]);

  fixture.notify();
  assert.deepEqual((await cache.ensureFresh(fixture.paseo, { cwd: "~/repo", timeoutMs: 1 })).map(({ provider }) => provider), ["repo"]);
  assert.deepEqual(await cache.ensureFresh(fixture.paseo, { cwd: "/new", timeoutMs: 1 }), []);
  cache.dispose();
});

test("an invalidation or disposal prevents an older request from restoring a cached snapshot", async () => {
  const fixture = pendingCatalogFixture();
  const cache = createProviderCatalogCache();
  const beforeInvalidation = cache.refresh(fixture.paseo, { cwd: "/repo" });
  fixture.notify();
  const afterInvalidation = cache.refresh(fixture.paseo, { cwd: "/repo" });
  assert.equal(fixture.requests.length, 2);
  fixture.requests[0].complete("stale");
  await beforeInvalidation;
  assert.deepEqual(cache.getCachedProviders("/repo"), []);
  fixture.requests[1].complete("fresh");
  assert.equal((await afterInvalidation).fetchedAt, "fresh");
  const pending = cache.refresh(fixture.paseo, { cwd: "/other" });
  cache.dispose();
  fixture.requests[2].complete("disposed");
  await pending;
  assert.deepEqual(cache.getCachedProviders("/repo"), []);
  assert.deepEqual(cache.getCachedProviders("/other"), []);
});

test("forced refresh supersedes a non-forced request and coalesces other forced refreshes", async () => {
  const fixture = pendingCatalogFixture();
  const cache = createProviderCatalogCache();
  const ordinary = cache.refresh(fixture.paseo, { cwd: "/repo" });
  const force = cache.refresh(fixture.paseo, { cwd: "/repo", forceRefresh: true });
  const duplicateForce = cache.refresh(fixture.paseo, { cwd: "/repo", forceRefresh: true });
  await Promise.resolve();
  assert.equal(fixture.requests.length, 2);
  assert.equal(fixture.forceRefreshes(), 1);
  fixture.requests[1].complete("forced");
  assert.equal((await force).fetchedAt, "forced");
  assert.deepEqual(await duplicateForce, await force);
  fixture.requests[0].complete("ordinary");
  await ordinary;
  assert.equal((await cache.refresh(fixture.paseo, { cwd: "/repo" })).fetchedAt, "forced");
  cache.dispose();
});

test("provider catalog retains at most 32 recently used cwd scopes", async () => {
  const fixture = paseoFixture();
  const cache = createProviderCatalogCache();
  const get = (index: number) => cache.refresh(fixture.paseo, { cwd: `/repo/${index}` });
  for (let index = 0; index < 32; index++) {
    assert.equal((await get(index)).fetchedAt, `snapshot-${index + 1}`);
  }
  assert.equal((await get(0)).fetchedAt, "snapshot-1");
  await get(32);
  assert.equal((await get(0)).fetchedAt, "snapshot-1");
  assert.equal((await get(1)).fetchedAt, "snapshot-34");
  cache.dispose();
});
