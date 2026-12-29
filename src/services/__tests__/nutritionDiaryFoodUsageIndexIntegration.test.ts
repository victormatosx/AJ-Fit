/**
 * Etapa 7 (F-02, final-audit finding) — a lacuna que a auditoria final
 * identificou: `nutritionDiary.ts` e `foodUsageIndex.ts` eram testados
 * separadamente (um mocka o outro), mas nenhum teste exercitava os dois
 * módulos REAIS em conjunto. Este arquivo faz exatamente isso:
 *
 *  - `nutritionDiary.ts` real (addDiaryFood/updateDiaryEntryGrams/
 *    removeDiaryEntry/moveDiaryEntry/loadDiaryDay).
 *  - `foodUsageIndex.ts` real (índice, frecency, metadados, tombstones).
 *  - `personalizedSuggestions.ts` real.
 *
 * Só o Firestore (`firebase/firestore`, `../lib/firebase`), o protocolo
 * transacional (`../nutritionDiaryProtocol`) e o AsyncStorage
 * (`@react-native-async-storage/async-storage`) são mockados — nunca os
 * módulos internos cuja integração está sendo validada.
 *
 * Complementa (não substitui) `nutritionDiaryFoodUsageIndexWiring.test.ts`
 * (que mocka `foodUsageIndex.ts` para testar SÓ os call sites) e
 * `foodUsageIndex.test.ts` (que testa o índice isolado).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/firebase', () => ({ db: {} }));

const protocolState = vi.hoisted(() => ({ transactional: false }));
const protocolMocks = vi.hoisted(() => ({
  sendDiaryCommandResult: vi.fn(async (_uid: string, payload: Record<string, unknown>) => ({
    status: 'recorded' as const,
    itemIds: [typeof payload.itemId === 'string' ? payload.itemId : 'synthetic-transactional-id'],
    replayed: false,
  })),
}));
vi.mock('../nutritionDiaryProtocol', () => ({
  usesTransactionalDiary: async () => protocolState.transactional,
  sendDiaryCommandResult: protocolMocks.sendDiaryCommandResult,
}));

vi.mock('../nutritionFoods', () => ({
  loadCatalogFood: vi.fn(async () => ({ name: 'Arroz', nutritionPer100g: { kcal: 130, proteinG: 2.5, carbsG: 28, fatG: 0 } })),
  loadCustomFood: vi.fn(async () => null),
}));
vi.mock('../foodLogCatalog', () => ({ loadFoodLogEntry: vi.fn(async () => null) }));
vi.mock('../nutritionRecipes', () => ({ loadNutritionRecipe: vi.fn(async () => null), calculateStoredRecipeBreakdown: vi.fn() }));

// --- Minimal in-memory Firestore fake (mirrors the wiring test's) ---
type SnapshotCallback = (snapshot: unknown) => void;
const store = new Map<string, Record<string, unknown>>();
const AUTHORITATIVE_METADATA = { fromCache: false, hasPendingWrites: false };

function pathOf(args: unknown[]): string {
  let path = '';
  for (const arg of args) {
    if (typeof arg === 'string') path = path ? `${path}/${arg}` : arg;
    else if (arg && typeof arg === 'object' && 'path' in (arg as { path?: unknown })) {
      path = path ? `${path}/${(arg as { path: string }).path}` : (arg as { path: string }).path;
    }
  }
  return path;
}
function docSnap(path: string) {
  const data = store.get(path);
  return { exists: () => data !== undefined, data: () => data, id: path.split('/').at(-1)!, metadata: AUTHORITATIVE_METADATA };
}

let autoIdCounter = 0;
vi.mock('firebase/firestore', () => ({
  doc: (...args: unknown[]) => {
    const path = pathOf(args);
    const finalPath = args.length === 1 ? `${path}/auto-${(autoIdCounter += 1)}` : path;
    return { path: finalPath, id: finalPath.split('/').at(-1)! };
  },
  collection: (...args: unknown[]) => ({ path: pathOf(args) }),
  documentId: () => 'documentId',
  orderBy: () => undefined,
  startAt: () => undefined,
  endAt: () => undefined,
  query: (...args: unknown[]) => args[0],
  getDoc: vi.fn(async (ref: { path: string }) => docSnap(ref.path)),
  getDocFromServer: vi.fn(async (ref: { path: string }) => docSnap(ref.path)),
  getDocs: vi.fn(async (ref: { path: string }) => {
    const prefix = `${ref.path}/`;
    const docs = [...store.entries()]
      .filter(([path]) => path.startsWith(prefix) && path.slice(prefix.length).split('/').length === 1)
      .map(([path, data]) => ({ id: path.slice(prefix.length), data: () => data }));
    return { docs, metadata: AUTHORITATIVE_METADATA };
  }),
  runTransaction: vi.fn(async (_db: unknown, fn: (tx: unknown) => Promise<void>) => fn({
    get: async (ref: { path: string }) => docSnap(ref.path),
    set: (ref: { path: string }, data: Record<string, unknown>) => { store.set(ref.path, data); },
    update: (ref: { path: string }, data: Record<string, unknown>) => { store.set(ref.path, { ...(store.get(ref.path) ?? {}), ...data }); },
    delete: (ref: { path: string }) => { store.delete(ref.path); },
  })),
  onSnapshot: () => () => undefined,
  serverTimestamp: () => ({ __serverTimestamp: true }),
  Timestamp: { now: () => ({ __now: true, toMillis: () => Date.now() }) },
}));

// --- Real AsyncStorage stand-in (same in-memory pattern as foodUsageIndex.test.ts) ---
const asyncStorage = new Map<string, string>();
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => asyncStorage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => { asyncStorage.set(key, value); }),
    removeItem: vi.fn(async (key: string) => { asyncStorage.delete(key); }),
  },
}));

// eslint-disable-next-line import/first
import {
  addDiaryFood, loadDiaryDay, moveDiaryEntry, removeDiaryEntry, updateDiaryEntryGrams,
} from '../nutritionDiary';
// eslint-disable-next-line import/first
import {
  clearFoodUsageIndexMemory, getFoodUsageIndexSnapshot, parseFoodUsageIndex, rankFoodsByFrecency,
  recordFoodUsageMetadata, removeFoodUsageIndex, subscribeToFoodUsageIndexChanges,
} from '../../nutrition/foodLog/foodUsageIndex';
// eslint-disable-next-line import/first
import { buildPersonalizedFoodLogSuggestions, INITIAL_SUGGESTIONS_LIMIT } from '../../nutrition/foodLog/personalizedSuggestions';
// eslint-disable-next-line import/first
import { createPersonalizedFoodLogSearchProvider } from '../../nutrition/foodLog/personalizedSearchProvider';

const UID = 'uid-integration';
const indexKey = (uid: string) => `ajfit:food-usage-index:v1:${uid}`;

/**
 * `addDiaryFood`/`updateDiaryEntryGrams`/`removeDiaryEntry` deliberately
 * feed the index FIRE-AND-FORGET (`void recordFoodUsageConfirmed(...)`,
 * never awaited by the mutation function itself — see
 * `recordConfirmedFoodUsage`'s own doc comment: the diary write must never
 * block on local-index work). That means the diary mutation's own promise
 * can resolve before the index's internal, serially-queued
 * `mutate()` has actually finished. A real caller never needs to wait for
 * this; this test file does, since it asserts on the index's resulting
 * STATE — `vi.waitFor` polls until the fire-and-forget write has actually
 * landed, rather than asserting on a racy snapshot.
 */
async function waitForIndexSnapshot(
  uid: string, assertion: (snapshot: Awaited<ReturnType<typeof getFoodUsageIndexSnapshot>>) => void,
): Promise<void> {
  await vi.waitFor(async () => assertion(await getFoodUsageIndexSnapshot(uid)), { timeout: 2000, interval: 5 });
}

beforeEach(() => {
  store.clear();
  asyncStorage.clear();
  protocolState.transactional = false;
  protocolMocks.sendDiaryCommandResult.mockClear();
  clearFoodUsageIndexMemory(UID);
  clearFoodUsageIndexMemory('uid-integration-b');
});

describe('F-02 — integração real: nutritionDiary.ts + foodUsageIndex.ts + personalizedSuggestions.ts', () => {
  it('registro alimentar confirmado (addDiaryFood real) alimenta o índice real, e o alimento passa a aparecer nas sugestões reais', async () => {
    await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events.map((e) => e.foodId)).toEqual(['flc_rice']));

    const snapshot = await getFoodUsageIndexSnapshot(UID);
    const ranking = rankFoodsByFrecency(snapshot, { now: new Date('2026-12-01T12:00:00Z') });
    expect(ranking.map((r) => r.foodId)).toEqual(['flc_rice']);

    const suggestions = buildPersonalizedFoodLogSuggestions({
      usageFrecencyRanking: ranking,
      knownMetadata: [{ foodId: 'flc_rice', name: 'Arroz', nutritionPer100g: { kcal: 130, proteinG: 2.5, carbsG: 28, fatG: 0 } }],
      limit: INITIAL_SUGGESTIONS_LIMIT,
    });
    expect(suggestions[0]?.foodId).toBe('flc_rice');
  });

  it('o alimento registrado pode participar da ampliação histórica da busca (F-04) depois que seus metadados completos são capturados', async () => {
    // 'catalog_food' aqui (não 'food_log_catalog') — a resolução de
    // nutrição autoritativa para 'food_log_catalog' passa por
    // `loadFoodLogEntry` (mockado como sempre-nulo neste arquivo); o ponto
    // deste teste é a integração índice-real + provider-real, não a
    // origem exata da mutação do diário.
    await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_off_whey_real', 30);
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(1));
    // Simula a captura de metadados que `FoodSearchScreen.selectFoodLogResult`
    // faz no momento da seleção, com o `FoodLogEntry` já resolvido ali —
    // nenhuma leitura nova é necessária para ESTA chamada em si.
    await recordFoodUsageMetadata(UID, {
      foodId: 'flc_off_whey_real', name: 'Whey Protein Real', sourceType: 'off', sourceId: 'whey-real-1', sourceName: 'Open Food Facts',
      nutritionPer100g: { kcal: 380, proteinG: 80, carbsG: 5, fatG: 3 },
    });
    const snapshot = await getFoodUsageIndexSnapshot(UID);
    const ranking = rankFoodsByFrecency(snapshot, { now: new Date('2026-12-01T12:00:00Z') });
    const metadataMap = new Map(Object.entries(snapshot?.metadataByFoodId ?? {}));

    const base = { providerName: 'base', search: async () => ({ foods: [], nextCursor: null }) };
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    const result = await provider.search('whey', {
      frecencyScores: new Map(ranking.map((r) => [r.foodId, r.score])), historicalFoodMetadata: metadataMap,
    });
    expect(result.foods.some((f) => f.id === 'flc_off_whey_real')).toBe(true);
    expect(result.needsRevalidationIds?.has('flc_off_whey_real')).toBe(true);
  });

  it('retry (replay confirmado novamente para o MESMO itemId) nunca duplica o evento', async () => {
    protocolState.transactional = true;
    protocolMocks.sendDiaryCommandResult.mockResolvedValue({ status: 'recorded', itemIds: ['di_fixed'], replayed: false });
    await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(1));
    protocolMocks.sendDiaryCommandResult.mockResolvedValue({ status: 'recorded', itemIds: ['di_fixed'], replayed: true });
    await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(1));
  });

  it('replay desconhecido (backend confirma um itemId que o índice local nunca viu) é incorporado corretamente — cenário crítico de conexão perdida/retry', async () => {
    protocolState.transactional = true;
    protocolMocks.sendDiaryCommandResult.mockResolvedValue({ status: 'recorded', itemIds: ['di_never_seen_locally'], replayed: true });
    await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events.map((e) => e.itemId)).toEqual(['di_never_seen_locally']));
  });

  it('edição (updateDiaryEntryGrams, mesmo itemId) nunca aumenta a frequência', async () => {
    const result = await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
    const itemId = result.itemIds[0];
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(1));
    await updateDiaryEntryGrams(UID, '2026-12-01', 'lunch', itemId, 'catalog_food', 'flc_rice', 150);
    await waitForIndexSnapshot(UID, (snapshot) => {
      expect(snapshot?.events).toHaveLength(1);
      expect(snapshot?.events[0].itemId).toBe(itemId);
    });
  });

  it('movimentação (moveDiaryEntry) nunca aumenta a frequência — nunca toca o índice', async () => {
    const result = await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
    const itemId = result.itemIds[0];
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(1));
    await moveDiaryEntry(UID, '2026-12-01', 'lunch', 'dinner', itemId);
    const snapshot = await getFoodUsageIndexSnapshot(UID);
    expect(snapshot?.events).toHaveLength(1); // o mesmo evento de antes, intocado — move nunca chama o índice
    expect(snapshot?.events[0].itemId).toBe(itemId);
  });

  it('exclusão (removeDiaryEntry) remove a contribuição do evento', async () => {
    const result = await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(1));
    await removeDiaryEntry(UID, '2026-12-01', 'lunch', result.itemIds[0]);
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(0));
  });

  it('replay antigo (confirmação tardia de um item já excluído, DENTRO do limite de tombstones) nunca ressuscita o registro', async () => {
    protocolState.transactional = true;
    protocolMocks.sendDiaryCommandResult.mockResolvedValue({ status: 'recorded', itemIds: ['di_fixed'], replayed: false });
    await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(1));
    await removeDiaryEntry(UID, '2026-12-01', 'lunch', 'di_fixed');
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(0));
    // Replay tardio da confirmação ORIGINAL (mesmo itemId), chegando depois da exclusão.
    protocolMocks.sendDiaryCommandResult.mockResolvedValue({ status: 'recorded', itemIds: ['di_fixed'], replayed: true });
    await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
    // Dá tempo para a chamada (fire-and-forget) acima terminar, e então
    // confirma que o resultado final ainda é zero eventos — nunca ressuscitado.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const snapshot = await getFoodUsageIndexSnapshot(UID);
    expect(snapshot?.events).toHaveLength(0);
  });

  it('reconciliação (loadDiaryDay real, dia completo) nunca duplica eventos já confirmados por uma mutação direta', async () => {
    const result = await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(1));
    // `loadDiaryDay` lê o dia inteiro do Firestore fake (que já reflete a
    // escrita acima, já que `addDiaryFood` legado escreve nos MESMOS
    // documentos que `loadDiaryDay` lê) e reconcilia passivamente.
    await loadDiaryDay(UID, '2026-12-01');
    await waitForIndexSnapshot(UID, (snapshot) => {
      expect(snapshot?.events).toHaveLength(1);
      expect(snapshot?.events[0].itemId).toBe(result.itemIds[0]);
    });
  });

  it('metadados (F-04) são persistidos e recuperados corretamente, inclusive após um "restart" (cache em memória limpo)', async () => {
    await recordFoodUsageMetadata(UID, {
      foodId: 'flc_off_whey_real', name: 'Whey Protein Real', sourceType: 'off', sourceId: 'whey-real-1', sourceName: 'Open Food Facts',
      nutritionPer100g: { kcal: 380, proteinG: 80, carbsG: 5, fatG: 3 }, brandName: 'MarcaX',
    });
    clearFoodUsageIndexMemory(UID); // simula reinício do app
    const snapshot = await getFoodUsageIndexSnapshot(UID);
    expect(snapshot?.metadataByFoodId.flc_off_whey_real).toMatchObject({
      foodId: 'flc_off_whey_real', name: 'Whey Protein Real', sourceType: 'off', brandName: 'MarcaX',
    });
  });

  it('migração (v1 legado pré-existente no AsyncStorage) preserva os eventos anteriores ao primeiro acesso pós-Etapa-7', async () => {
    const legacyV1 = {
      schemaVersion: 1 as const, uid: UID, updatedAt: 1000,
      events: [{ itemId: 'legacy-item', foodId: 'flc_legacy', source: 'catalog_food' as const, localDate: '2026-11-01', revision: 0 }],
      tombstones: ['legacy-deleted-item'],
    };
    expect(parseFoodUsageIndex(JSON.stringify(legacyV1), UID)).toEqual(legacyV1); // confirma que o payload semeado é um v1 válido
    asyncStorage.set(indexKey(UID), JSON.stringify(legacyV1));
    const snapshot = await getFoodUsageIndexSnapshot(UID);
    // Etapa 9 (reconciliation-fix) — schemaVersion agora é 3 (adiciona
    // proveniência de tombstone, `upgradeV1ToV2` + `upgradeV2ToV3`
    // encadeados em uma única leitura): o v1 original não tinha nenhuma
    // proveniência, então o tombstone legado é classificado como
    // `reconciliation_absence` (a escolha conservadora que habilita
    // recuperação — ver `upgradeV2ToV3`'s doc comment).
    expect(snapshot?.schemaVersion).toBe(3); // promovido para v3 na leitura
    expect(snapshot?.events).toEqual(legacyV1.events); // nenhum evento perdido
    expect(snapshot?.tombstones).toEqual([{ itemId: 'legacy-deleted-item', localDate: null, removedAt: 1000, source: 'reconciliation_absence' }]);
    expect(snapshot?.metadataByFoodId).toEqual({}); // reconstrução progressiva — nada inventado
    // O índice migrado continua funcional para novas operações.
    await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
    await waitForIndexSnapshot(UID, (after) => expect(after?.events.map((e) => e.foodId).sort()).toEqual(['flc_legacy', 'flc_rice']));
  });

  it('falha de armazenamento local (AsyncStorage.setItem rejeita) nunca impede o registro alimentar confirmado de retornar com sucesso', async () => {
    const asyncStorageModule = await import('@react-native-async-storage/async-storage');
    vi.mocked(asyncStorageModule.default.setItem).mockRejectedValueOnce(new Error('disk full'));
    const result = await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
    expect(result.status).toBe('recorded'); // a escrita no diário nunca depende do índice local
  });

  it('logout (clearFoodUsageIndexMemory) preserva o índice persistido — só a sessão ativa em memória é limpa', async () => {
    await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(1));
    clearFoodUsageIndexMemory(UID);
    expect(asyncStorage.has(indexKey(UID))).toBe(true);
    const snapshot = await getFoodUsageIndexSnapshot(UID);
    expect(snapshot?.events).toHaveLength(1);
  });

  it('troca de conta mantém isolamento — a conta B nunca enxerga eventos registrados pela conta A', async () => {
    const UID_B = 'uid-integration-b';
    await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(1));
    const snapshotB = await getFoodUsageIndexSnapshot(UID_B);
    expect(snapshotB?.events).toHaveLength(0);
  });

  it('exclusão de conta (removeFoodUsageIndex) impede persistência tardia de uma operação já em voo', async () => {
    await removeFoodUsageIndex(UID);
    await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100); // a escrita no diário em si sempre sucede
    await new Promise((resolve) => setTimeout(resolve, 20)); // dá tempo para a tentativa de escrita fire-and-forget do índice, bloqueada
    const snapshot = await getFoodUsageIndexSnapshot(UID); // o índice local permanece bloqueado/vazio
    expect(snapshot).toBeNull();
    expect(asyncStorage.has(indexKey(UID))).toBe(false);
  });

  it('10. o fluxo do "+" por refeição do Diário (addDiaryFood real -> recordConfirmedFoodUsage -> mutate -> notify) continua funcionando e notifica uma assinatura local ativa sem nenhuma intervenção na prop `visible`', async () => {
    // Uid dedicado — o teste anterior ("exclusão de conta") bloqueia permanentemente UID via `removeFoodUsageIndex`, e `blockedUids` é module-level, nunca resetado entre testes.
    const uidPlusFlow = 'uid-integration-plus-flow';
    const received: number[] = [];
    const unsubscribe = subscribeToFoodUsageIndexChanges(uidPlusFlow, (version) => { received.push(version); });
    try {
      await addDiaryFood(uidPlusFlow, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
      await vi.waitFor(() => expect(received.length).toBeGreaterThanOrEqual(1), { timeout: 2000, interval: 5 });
      const snapshot = await getFoodUsageIndexSnapshot(uidPlusFlow);
      expect(snapshot?.events.map((e) => e.foodId)).toEqual(['flc_rice']);

      await removeDiaryEntry(uidPlusFlow, '2026-12-01', 'lunch', snapshot!.events[0].itemId);
      await vi.waitFor(() => expect(received.length).toBeGreaterThanOrEqual(2), { timeout: 2000, interval: 5 });
      const afterRemove = await getFoodUsageIndexSnapshot(uidPlusFlow);
      expect(afterRemove?.events).toHaveLength(0);
    } finally {
      unsubscribe();
    }
  });
});
