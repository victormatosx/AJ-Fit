/**
 * Local, reproducible timing — NOT a device/production performance
 * guarantee (see the implementation report's benchmarks section for that
 * caveat spelled out). Measures: (1) writing N confirmed events one at a
 * time (worst case — the realistic path, since real usage never bulk-writes),
 * and (2) ranking N events via `rankFoodsByFrecency` (pure, synchronous).
 * Run with `npx vitest run foodUsageIndex.benchmark.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const storage = new Map<string, string>();
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => { storage.set(key, value); }),
    removeItem: vi.fn(async (key: string) => { storage.delete(key); }),
  },
}));

// eslint-disable-next-line import/first
import { getFoodUsageIndexSnapshot, rankFoodsByFrecency, recordFoodUsageConfirmed } from '../foodUsageIndex';

beforeEach(() => storage.clear());

function utcLocalDateString(daysSinceEpoch: number): string {
  return new Date(daysSinceEpoch * 86_400_000).toISOString().slice(0, 10);
}

async function writeN(uid: string, n: number): Promise<number> {
  const baseDay = Math.floor(Date.UTC(2025, 0, 1) / 86_400_000);
  const start = performance.now();
  for (let index = 0; index < n; index += 1) {
    await recordFoodUsageConfirmed(uid, {
      itemId: `i${index}`, foodId: `f${index % 200}`, source: 'catalog_food',
      localDate: utcLocalDateString(baseDay + (index % 90)), revision: 0,
    });
  }
  return performance.now() - start;
}

describe('foodUsageIndex — local benchmark (informational, not a device guarantee)', () => {
  it.each([100, 1000, 5000])('writes %i sequential confirmed events and ranks them', async (n) => {
    const uid = `bench-${n}`;
    const writeMs = await writeN(uid, n);
    const snapshot = await getFoodUsageIndexSnapshot(uid);
    expect(snapshot?.events.length).toBe(Math.min(n, 5000));

    const rankStart = performance.now();
    const ranking = rankFoodsByFrecency(snapshot, { now: new Date('2025-06-01T00:00:00Z') });
    const rankMs = performance.now() - rankStart;

    // eslint-disable-next-line no-console
    console.log(`[foodUsageIndex benchmark] n=${n} writeTotalMs=${writeMs.toFixed(1)} writeAvgMs=${(writeMs / n).toFixed(3)} rankMs=${rankMs.toFixed(2)} rankedFoods=${ranking.length}`);
    expect(ranking.length).toBeGreaterThan(0);
  }, 60_000);
});
