import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';

/**
 * Ajuste pontual #2 (auditoria 2026-12) — kill switch operacional para as 4
 * operações críticas de Minha Biblioteca (`createNutritionRecipeV1`,
 * `updateNutritionRecipeV1`, `deleteNutritionRecipeV1`, `deleteCustomFoodV1`).
 *
 * O cenário que este switch existe para cobrir: um cliente ANTIGO (sob as
 * Rules legadas, que ainda permitem escrita direta em `nutritionRecipes`)
 * grava uma receita referenciando um alimento IMEDIATAMENTE DEPOIS que
 * `deleteCustomFoodV1` já excluiu esse mesmo alimento — a função só pode
 * verificar dependências no momento em que ela própria roda; não há como
 * impedir uma escrita direta FUTURA de um cliente que as Rules ainda
 * permitem. A única forma real de fechar essa janela é garantir que a
 * exclusão (e as demais operações desta família) nunca estejam ativas
 * enquanto as Rules legadas ainda permitirem escrita direta — ou seja,
 * ativar/desativar as duas coisas em conjunto.
 *
 * Etapa 10 (auditoria final) — FAIL-CLOSED invertido: a semântica anterior
 * ("ausente ou locked !== true = liberado") tratava qualquer estado incerto
 * (documento ausente, campo malformado, leitura falhando) como "destravado
 * por padrão" — exatamente o oposto do que um kill switch de segurança deve
 * fazer. Agora a regra é a inversa: SOMENTE um documento EXISTENTE com
 * `locked === false` (booleano, não truthy) autoriza a operação. Qualquer
 * outro estado — documento ausente, `locked` de outro tipo ou ausente,
 * `locked === true`, ou a própria leitura do documento falhando — BLOQUEIA.
 * Isso significa que o documento `nutritionRolloutConfig/libraryIntegrityLock`
 * DEVE ser semeado com `{ locked: false }` como parte do deploy inicial —
 * ver `docs/nutrition/13_rollout/library_integrity_rollout.md` (runbook
 * atualizado) para o procedimento. Sem esse seed, as 4 operações desta
 * família ficam bloqueadas por padrão, deliberadamente.
 *
 * Reaproveita a MESMA coleção/convenção já usada por `requireNutritionRollout`
 * (`nutrition/generation/rollout.ts`) e por `workoutExecutionProtocolConfig`
 * (`firestore.rules`) — nenhuma nova Function, nenhuma nova coleção, nenhuma
 * consulta recorrente: é lido UMA VEZ por chamada, DENTRO da mesma
 * transação que cada handler já abre — mas agora como a PRIMEIRA leitura da
 * transação (antes de qualquer outra), não misturada no `Promise.all` das
 * demais — para que um bloqueio nunca pague o custo das leituras seguintes,
 * e para que o teste de falha de leitura possa isolar exatamente este
 * caminho. `locked: true` só é escrito por quem opera o sistema, via Admin
 * SDK/Console — `firestore.rules` já nega qualquer escrita de cliente neste
 * documento (`match /nutritionRolloutConfig/{configId} { allow write: if
 * false; }`, sem exceção por id).
 *
 * Runbook de rollback: ver `docs/nutrition/13_rollout/
 * library_integrity_rollout.md` — a ativação do lock (`locked: true`) é uma
 * CONDIÇÃO NECESSÁRIA mas NUNCA SUFICIENTE para autorizar reverter
 * `firestore.rules` para a versão legada depois que QUALQUER exclusão real
 * tiver acontecido em produção; ver o runbook para o motivo (irreversível).
 */
export const LIBRARY_INTEGRITY_LOCK_COLLECTION = 'nutritionRolloutConfig';
export const LIBRARY_INTEGRITY_LOCK_DOC_ID = 'libraryIntegrityLock';

export function libraryIntegrityLockRef(db: Firestore) {
  return db.collection(LIBRARY_INTEGRITY_LOCK_COLLECTION).doc(LIBRARY_INTEGRITY_LOCK_DOC_ID);
}

function locked(): never {
  // Same error for every denied state (absent/malformed/true/read-failure) —
  // the client only ever needs "can't write right now", never WHY.
  throw new HttpsError('unavailable', 'NUTRITION_LIBRARY_WRITES_LOCKED');
}

/**
 * The ONLY entry point every one of the 4 handlers calls, as the FIRST read
 * of their transaction. Never returns a snapshot to the caller — it either
 * resolves (writes authorized) or throws (fail-closed). Reading the lock
 * itself is wrapped in its own try/catch so a transient read failure is
 * indistinguishable, from the caller's perspective, from an explicit
 * `locked: true` — both deny, neither ever falls through to "proceed".
 */
export async function assertLibraryWritesUnlocked(tx: Transaction, db: Firestore): Promise<void> {
  let snap;
  try {
    snap = await tx.get(libraryIntegrityLockRef(db));
  } catch {
    locked();
  }
  if (!snap.exists) locked();
  if (snap.get('locked') !== false) locked();
}
