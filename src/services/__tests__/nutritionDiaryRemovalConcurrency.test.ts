/**
 * Etapa 11 — proteção lógica contra solicitações concorrentes de exclusão
 * do MESMO item do diário, independentemente de qualquer estado visual.
 *
 * Investigação prévia confirmou que `sendDiaryCommandResult` (protocolo
 * transacional) já dedupicava chamadas concorrentes IDÊNTICAS via seu
 * próprio mapa `flights` — mas `removeDiaryEntry` em si (caminho legado,
 * usado pela maioria das contas, incluindo toda conta nova) não tinha
 * NENHUMA proteção própria contra duas chamadas concorrentes para o mesmo
 * item. Este arquivo usa `nutritionDiary.ts` REAL (incluindo o novo mapa
 * `diaryEntryRemovals`) contra um Firestore simulado, para provar:
 *
 *  - Duas solicitações concorrentes do mesmo item resultam em UMA ÚNICA
 *    transação real e UMA ÚNICA atualização de frequência.
 *  - Uma exclusão malsucedida nunca reduz a frequência de consumo.
 *  - Depois de uma falha, uma nova tentativa genuína é possível (o mapa de
 *    deduplicação nunca fica "preso" num resultado antigo rejeitado).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/firebase', () => ({ db: {} }));

const protocolState = vi.hoisted(() => ({ transactional: false }));
vi.mock('../nutritionDiaryProtocol', () => ({
  usesTransactionalDiary: async () => protocolState.transactional,
  sendDiaryCommandResult: vi.fn(),
}));

vi.mock('../nutritionFoods', () => ({
  loadCatalogFood: vi.fn(async () => ({ name: 'Arroz', nutritionPer100g: { kcal: 130, proteinG: 2.5, carbsG: 28, fatG: 0 } })),
  loadCustomFood: vi.fn(async () => null),
}));
vi.mock('../foodLogCatalog', () => ({ loadFoodLogEntry: vi.fn(async () => null) }));
vi.mock('../nutritionRecipes', () => ({ loadNutritionRecipe: vi.fn(async () => null), calculateStoredRecipeBreakdown: vi.fn() }));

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

const transactionState = vi.hoisted(() => ({ runCount: 0, failNext: false }));
let autoIdCounter = 0;
vi.mock('firebase/firestore', () => ({
  doc: (...args: unknown[]) => {
    const path = pathOf(args);
    const finalPath = args.length === 1 ? `${path}/auto-${(autoIdCounter += 1)}` : path;
    return { path: finalPath, id: finalPath.split('/').at(-1)! };
  },
  collection: (...args: unknown[]) => ({ path: pathOf(args) }),
  documentId: () => 'documentId',
  orderBy: () => undefined, startAt: () => undefined, endAt: () => undefined,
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
  runTransaction: vi.fn(async (_db: unknown, fn: (tx: unknown) => Promise<void>) => {
    transactionState.runCount += 1;
    if (transactionState.failNext) { transactionState.failNext = false; throw new Error('simulated transaction failure'); }
    return fn({
      get: async (ref: { path: string }) => docSnap(ref.path),
      set: (ref: { path: string }, data: Record<string, unknown>) => { store.set(ref.path, data); },
      update: (ref: { path: string }, data: Record<string, unknown>) => { store.set(ref.path, { ...(store.get(ref.path) ?? {}), ...data }); },
      delete: (ref: { path: string }) => { store.delete(ref.path); },
    });
  }),
  onSnapshot: () => () => undefined,
  serverTimestamp: () => ({ __serverTimestamp: true }),
  Timestamp: { now: () => ({ __now: true, toMillis: () => Date.now() }) },
}));

const asyncStorage = new Map<string, string>();
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => asyncStorage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => { asyncStorage.set(key, value); }),
    removeItem: vi.fn(async (key: string) => { asyncStorage.delete(key); }),
  },
}));

// eslint-disable-next-line import/first
import { addDiaryFood, removeDiaryEntry } from '../nutritionDiary';
// eslint-disable-next-line import/first
import { clearFoodUsageIndexMemory, getFoodUsageIndexSnapshot } from '../../nutrition/foodLog/foodUsageIndex';

const UID = 'uid-removal-concurrency';

async function waitForIndexSnapshot(
  uid: string, assertion: (snapshot: Awaited<ReturnType<typeof getFoodUsageIndexSnapshot>>) => void,
): Promise<void> {
  await vi.waitFor(async () => assertion(await getFoodUsageIndexSnapshot(uid)), { timeout: 2000, interval: 5 });
}

beforeEach(() => {
  store.clear();
  asyncStorage.clear();
  protocolState.transactional = false;
  transactionState.runCount = 0;
  transactionState.failNext = false;
  clearFoodUsageIndexMemory(UID);
});

describe('removeDiaryEntry — proteção lógica contra exclusões concorrentes do mesmo item (Etapa 11)', () => {
  it('duas solicitações concorrentes de exclusão do MESMO item resultam em uma única transação real e uma única atualização de frequência', async () => {
    const added = await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(1));
    transactionState.runCount = 0; // zera a contagem do add acima — só nos importa a fase de remoção

    const itemId = added.itemIds[0];
    const [resultA, resultB] = await Promise.all([
      removeDiaryEntry(UID, '2026-12-01', 'lunch', itemId),
      removeDiaryEntry(UID, '2026-12-01', 'lunch', itemId),
    ]);

    expect(resultA).toEqual(resultB); // mesma solicitação efetiva, mesmo resultado compartilhado
    expect(transactionState.runCount).toBe(1); // uma ÚNICA transação real, não duas
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(0));
  });

  it('exclusão bem-sucedida remove o evento — a frequência reflete corretamente a exclusão confirmada', async () => {
    const added = await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(1));
    await removeDiaryEntry(UID, '2026-12-01', 'lunch', added.itemIds[0]);
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(0));
  });

  it('exclusão malsucedida (transação falha) NUNCA reduz a frequência de consumo — o evento permanece no índice', async () => {
    const added = await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(1));

    transactionState.failNext = true;
    await expect(removeDiaryEntry(UID, '2026-12-01', 'lunch', added.itemIds[0])).rejects.toThrow();
    // Dá tempo para qualquer efeito colateral indevido se manifestar — não deve haver nenhum.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const snapshot = await getFoodUsageIndexSnapshot(UID);
    expect(snapshot?.events).toHaveLength(1); // o evento NUNCA foi removido — a falha não chegou a confirmar nada
  });

  it('liberação correta após falha: uma nova tentativa genuína (não presa a um resultado antigo rejeitado) pode ter sucesso', async () => {
    const added = await addDiaryFood(UID, '2026-12-01', 'lunch', 'catalog_food', 'flc_rice', 100);
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(1));

    transactionState.failNext = true;
    await expect(removeDiaryEntry(UID, '2026-12-01', 'lunch', added.itemIds[0])).rejects.toThrow();

    // Nova tentativa (equivalente ao usuário tocando "excluir" de novo após o erro) — deve executar de verdade, não reutilizar a promise rejeitada anterior.
    await removeDiaryEntry(UID, '2026-12-01', 'lunch', added.itemIds[0]);
    await waitForIndexSnapshot(UID, (snapshot) => expect(snapshot?.events).toHaveLength(0));
    expect(transactionState.runCount).toBe(3); // add (1) + tentativa falha (2) + tentativa bem-sucedida (3)
  });

  it('duas solicitações concorrentes para o MESMO item no caminho TRANSACIONAL também compartilham uma única atualização de frequência (proteção independe do caminho legado/transacional)', async () => {
    protocolState.transactional = true;
    const sendDiaryCommandResultMock = vi.mocked((await import('../nutritionDiaryProtocol')).sendDiaryCommandResult);
    let removeCalls = 0;
    sendDiaryCommandResultMock.mockImplementation(async (_uid, payload) => {
      if ((payload as { action?: string }).action === 'remove') removeCalls += 1;
      return { status: 'recorded', itemIds: [(payload as { itemId?: string }).itemId ?? 'synthetic'], replayed: false };
    });

    const [resultA, resultB] = await Promise.all([
      removeDiaryEntry(UID, '2026-12-01', 'lunch', 'tx-item-1'),
      removeDiaryEntry(UID, '2026-12-01', 'lunch', 'tx-item-1'),
    ]);
    expect(resultA).toEqual(resultB);
    expect(removeCalls).toBe(1); // a dedup do nutritionDiary.ts evita uma segunda chamada, mesmo quando sendDiaryCommandResult também dedupicaria por payload
  });
});
