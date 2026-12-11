/**
 * Etapa 10 (auditoria final, Bloco 3) — primitiva de cache compartilhada
 * por todos os caches em memória do módulo de nutrição
 * (`nutritionOwnItemsCache.ts`, favoritos em `nutritionFavorites.ts`):
 * TTL por chave, coalescimento de requisições concorrentes para a MESMA
 * chave (uma leitura, nunca duas), e — o ponto que as etapas anteriores
 * não cobriam — uma geração por chave que garante que uma requisição JÁ EM
 * ANDAMENTO no momento de uma invalidação NUNCA repovoa o cache com o
 * valor (agora obsoleto) que ela estava buscando. Sem isso, a sequência
 * "abrir tela (dispara leitura) -> editar um item em outra aba -> leitura
 * antiga da primeira tela termina e sobrescreve o cache recém-invalidado"
 * reintroduziria dado obsoleto silenciosamente.
 */
const DEFAULT_TTL_MS = 5 * 60_000;

interface CacheEntry<T> { value: T; expiresAt: number }

export class InvalidatableCache<T> {
  private readonly ttlMs: number;
  private readonly cache = new Map<string, CacheEntry<T>>();
  private readonly inFlight = new Map<string, Promise<T>>();
  private readonly generation = new Map<string, number>();

  constructor(ttlMs: number = DEFAULT_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  private currentGeneration(key: string): number {
    return this.generation.get(key) ?? 0;
  }

  async get(key: string, fetcher: () => Promise<T>): Promise<T> {
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const generationAtStart = this.currentGeneration(key);
    const promise = fetcher()
      .then((value) => {
        // Only write back if nothing invalidated this key WHILE this fetch
        // was in flight — otherwise this is exactly the stale-repopulation
        // race this class exists to prevent.
        if (this.currentGeneration(key) === generationAtStart) {
          this.cache.set(key, { value, expiresAt: Date.now() + this.ttlMs });
        }
        return value;
      })
      .finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, promise);
    return promise;
  }

  /** Invalidates one exact key. A fetch already in flight for this key will never repopulate it. */
  invalidate(key: string): void {
    this.cache.delete(key);
    this.inFlight.delete(key);
    this.generation.set(key, this.currentGeneration(key) + 1);
  }

  /** Invalidates every key starting with `prefix` — for callers (e.g. a mutation keyed only by uid) that don't know every variant key (e.g. per-id-list) a user's cache may hold. */
  invalidateByPrefix(prefix: string): void {
    for (const key of this.cache.keys()) if (key.startsWith(prefix)) this.invalidate(key);
    for (const key of this.inFlight.keys()) if (key.startsWith(prefix)) this.invalidate(key);
  }

  clear(): void {
    this.cache.clear();
    this.inFlight.clear();
    this.generation.clear();
  }
}
