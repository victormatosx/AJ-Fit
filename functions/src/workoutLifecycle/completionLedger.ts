import type { DocumentData, DocumentReference, Transaction } from 'firebase-admin/firestore';
import { scheduleEventDocumentId } from './scheduleEngine/identities';

export const COMPLETION_EVENT_FIELDS = ['type', 'programInstanceId', 'sessionIndex', 'scheduledDate', 'occurrence', 'executionId'];

export function completionEventId(execution: DocumentData): string {
  const base = scheduleEventDocumentId({ type: 'COMPLETED', sessionIndex: execution.sessionIndex,
    scheduledDate: execution.scheduledLocalDate, programInstanceId: execution.programInstanceId });
  return (execution.occurrence ?? 1) > 1 ? `${base}_o${execution.occurrence}` : base;
}

function identity(program: unknown, instance: unknown, session: unknown, date: unknown, occurrence: unknown): string {
  return JSON.stringify([program, instance ?? null, session, date, occurrence]);
}

export function completionFactKey(id: string, data: DocumentData, programId: string): string | null {
  if (data.type !== 'COMPLETED' || !Number.isInteger(data.sessionIndex) || typeof data.scheduledDate !== 'string') return null;
  const base = scheduleEventDocumentId({ type: 'COMPLETED', sessionIndex: data.sessionIndex,
    scheduledDate: data.scheduledDate, programInstanceId: data.programInstanceId });
  const suffix = id.startsWith(`${base}_o`) ? /_o([1-9][0-9]*)$/.exec(id) : null;
  const occurrence = data.occurrence ?? (suffix ? Number(suffix[1]) : 1);
  if (!Number.isInteger(occurrence) || occurrence < 1) return null;
  return identity(programId, data.programInstanceId, data.sessionIndex, data.scheduledDate, occurrence);
}

export function executionFactKey(data: DocumentData): string {
  return identity(data.programId, data.programInstanceId, data.sessionIndex, data.scheduledLocalDate, data.occurrence ?? 1);
}

/** Batch RPCs and indexed identities; every read stays transactional. */
export async function readCompletionFacts(tx: Transaction, root: DocumentReference, executions: DocumentData[]): Promise<Set<string>> {
  if (!executions.length) return new Set();
  const refs = [...new Map(executions.map(data => {
    const ref = root.collection('workoutPrograms').doc(data.programId).collection('scheduleEvents').doc(completionEventId(data));
    return [ref.path, ref] as const;
  })).values()];
  const facts = new Set<string>();
  const direct = await tx.getAll(...refs, { fieldMask: COMPLETION_EVENT_FIELDS });
  for (const doc of direct) {
    const key = doc.exists ? completionFactKey(doc.id, doc.data()!, doc.ref.parent.parent!.id) : null;
    if (key) facts.add(key);
  }
  const ledgers = new Map<string, DocumentData>();
  for (const data of executions) if (!facts.has(executionFactKey(data))) {
    ledgers.set(JSON.stringify([data.programId, data.programInstanceId ?? null]), data);
  }
  await Promise.all([...ledgers.values()].map(async data => {
    const events = root.collection('workoutPrograms').doc(data.programId).collection('scheduleEvents');
    const query = data.programInstanceId ? events.where('programInstanceId', '==', data.programInstanceId) : events.where('type', '==', 'COMPLETED');
    const result = await tx.get(query.select(...COMPLETION_EVENT_FIELDS));
    for (const doc of result.docs) {
      const key = completionFactKey(doc.id, doc.data(), doc.ref.parent.parent!.id);
      if (key) facts.add(key);
    }
  }));
  return facts;
}
