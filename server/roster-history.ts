import { z } from "zod";
import type { RosterSnapshot } from "../shared/roster-timeline.ts";

const timestampSchema = z.iso.datetime({ offset: true });
const windowBeforeStartMs = 10_000;
const windowAfterCompletionMs = 20_000;
const matchToleranceMs = 60_000;

type RosterEntry = { startedAtMs: number; completedAtMs: number; snapshot: RosterSnapshot };
type RosterMatch = { recordedAt: string; snapshot: RosterSnapshot };
type BoundRosterEntry = RosterEntry & { callId?: string };
type AgentHistory = { entries: Map<number, BoundRosterEntry>; bindings: Map<string, number> };

function markUsed<Key, Value>(map: Map<Key, Value>, key: Key, value: Value): void {
  map.delete(key);
  map.set(key, value);
}

function evictOldest<Key, Value>(map: Map<Key, Value>, limit: number): Key | undefined {
  if (map.size <= limit) return;
  const oldest = map.keys().next().value;
  if (oldest !== undefined) map.delete(oldest);
  return oldest;
}

export function createRosterHistory({
  maxAgents = 100,
  maxEntriesPerAgent = 20,
  maxBindingsPerAgent = 50,
}: { maxAgents?: number; maxEntriesPerAgent?: number; maxBindingsPerAgent?: number } = {}) {
  const agents = new Map<string, AgentHistory>();
  let nextEntryId = 0;

  return {
    record(agentId: string, entry: RosterEntry): void {
      const history = agents.get(agentId) ?? { entries: new Map(), bindings: new Map() };
      history.entries.set(nextEntryId++, { ...entry });
      const evictedEntry = evictOldest(history.entries, maxEntriesPerAgent);
      if (evictedEntry !== undefined) {
        for (const [callId, entryId] of history.bindings) {
          if (entryId === evictedEntry) history.bindings.delete(callId);
        }
      }
      markUsed(agents, agentId, history);
      evictOldest(agents, maxAgents);
    },

    findMatch(agentId: string, { callId, timestamp }: { callId?: string; timestamp?: string }): RosterMatch | null {
      const history = agents.get(agentId);
      if (!history) return null;
      const { entries, bindings } = history;
      let matchId = callId === undefined ? undefined : bindings.get(callId);
      if (matchId === undefined) {
        const parsedTimestamp = timestampSchema.safeParse(timestamp);
        if (!parsedTimestamp.success) return null;
        const targetMs = Date.parse(parsedTimestamp.data);
        if (!Number.isFinite(targetMs)) return null;

        const candidates = Array.from(entries).flatMap(([entryId, entry]) => {
          if (callId !== undefined && entry.callId !== undefined && entry.callId !== callId) return [];
          const { startedAtMs, completedAtMs } = entry;
          const inWindow = targetMs >= startedAtMs - windowBeforeStartMs && targetMs <= completedAtMs + windowAfterCompletionMs;
          const distance = Math.min(Math.abs(targetMs - startedAtMs), Math.abs(targetMs - completedAtMs));
          const alreadyOwned = callId !== undefined && entry.callId === callId;
          return alreadyOwned || inWindow || distance <= matchToleranceMs
            ? [{ entryId, inWindow, distance, bound: entry.callId !== undefined, alreadyOwned, completedAtMs }]
            : [];
        });
        candidates.sort((a, b) =>
          Number(b.alreadyOwned) - Number(a.alreadyOwned)
          || Number(b.inWindow) - Number(a.inWindow)
          || Number(a.bound) - Number(b.bound)
          || a.distance - b.distance
          || b.completedAtMs - a.completedAtMs
          || b.entryId - a.entryId,
        );
        matchId = candidates[0]?.entryId;
      }
      if (matchId === undefined) return null;
      const entry = entries.get(matchId);
      if (!entry) return null;

      if (callId !== undefined) {
        entry.callId = callId;
        markUsed(bindings, callId, matchId);
        evictOldest(bindings, maxBindingsPerAgent);
      }
      markUsed(entries, matchId, entry);
      markUsed(agents, agentId, history);
      return { recordedAt: new Date(entry.completedAtMs).toISOString(), snapshot: entry.snapshot };
    },

    clear(): void {
      agents.clear();
    },
  };
}

export type RosterHistory = ReturnType<typeof createRosterHistory>;
