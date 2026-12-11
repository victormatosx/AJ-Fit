import { describe, expect, it, vi } from 'vitest';
import { InvalidatableCache } from '../nutritionCacheUtils';

describe('InvalidatableCache', () => {
  it('caches a resolved value and never re-fetches within the TTL', async () => {
    const fetcher = vi.fn(async () => 'value');
    const cache = new InvalidatableCache<string>(60_000);
    expect(await cache.get('k', fetcher)).toBe('value');
    expect(await cache.get('k', fetcher)).toBe('value');
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('coalesces concurrent requests for the same key into a single fetch', async () => {
    const fetcher = vi.fn(async () => 'value');
    const cache = new InvalidatableCache<string>(60_000);
    const [a, b] = await Promise.all([cache.get('k', fetcher), cache.get('k', fetcher)]);
    expect(a).toBe('value'); expect(b).toBe('value');
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('re-fetches after an explicit invalidation', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce('v1').mockResolvedValueOnce('v2');
    const cache = new InvalidatableCache<string>(60_000);
    expect(await cache.get('k', fetcher)).toBe('v1');
    cache.invalidate('k');
    expect(await cache.get('k', fetcher)).toBe('v2');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  /**
   * Etapa 10 (Bloco 3) — the exact race the instruction calls out: a fetch
   * already in flight when a write invalidates the cache must never
   * repopulate it with the now-stale value it was fetching.
   */
  it('NEVER lets a fetch already in flight repopulate the cache after it was invalidated mid-flight', async () => {
    const cache = new InvalidatableCache<string>(60_000);
    let resolveStale!: (value: string) => void;
    const staleFetcher = () => new Promise<string>((resolve) => { resolveStale = resolve; });
    const inFlight = cache.get('k', staleFetcher);
    cache.invalidate('k'); // invalidated WHILE the fetch above is still pending
    resolveStale('stale-value');
    await inFlight;
    const fresh = vi.fn(async () => 'fresh-value');
    expect(await cache.get('k', fresh)).toBe('fresh-value');
    expect(fresh).toHaveBeenCalledOnce(); // proves the stale value was never cached
  });

  it('invalidateByPrefix wipes every key starting with the prefix, leaving others untouched', async () => {
    const cache = new InvalidatableCache<string>(60_000);
    await cache.get('uid1:a', async () => 'a1');
    await cache.get('uid1:b', async () => 'b1');
    await cache.get('uid2:a', async () => 'a2');
    cache.invalidateByPrefix('uid1:');
    const refetchA = vi.fn(async () => 'a1-fresh');
    const refetchOther = vi.fn(async () => 'a2-fresh');
    expect(await cache.get('uid1:a', refetchA)).toBe('a1-fresh');
    expect(refetchA).toHaveBeenCalledOnce();
    expect(await cache.get('uid2:a', refetchOther)).toBe('a2'); // untouched, still cached
    expect(refetchOther).not.toHaveBeenCalled();
  });

  it('a rejected fetch is never cached — the next call retries instead of repeating the failure forever', async () => {
    const cache = new InvalidatableCache<string>(60_000);
    const fetcher = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('ok');
    await expect(cache.get('k', fetcher)).rejects.toThrow('offline');
    await expect(cache.get('k', fetcher)).resolves.toBe('ok');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('respects independent TTLs per instance', async () => {
    vi.useFakeTimers();
    try {
      const cache = new InvalidatableCache<string>(1000);
      const fetcher = vi.fn().mockResolvedValueOnce('v1').mockResolvedValueOnce('v2');
      expect(await cache.get('k', fetcher)).toBe('v1');
      vi.advanceTimersByTime(1001);
      expect(await cache.get('k', fetcher)).toBe('v2');
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
