import { lifecycleEventId, programInstanceIdForOperation } from './domain';
import { computeCycleProgression } from '../progressionEngineV2/cycleProgression';
import type { ProgressionV2Config } from '../progressionEngineV2/config';

type ProgressionInput = Parameters<typeof computeCycleProgression>[0];

/**
 * Renewal has its own accounting window; earned evolution still uses the whole
 * cycle. A committed activation event, never a pending/offered evolution, is
 * the durable boundary. Its deterministic identity also recognizes existing
 * renewals whose instance has the older AUTOMATIC_RECONCILIATION reason.
 */
export async function computeMotivationalRenewalWindow(input: {
  cycleId: string;
  activeProgramInstanceId: string;
  instances: readonly { programInstanceId: string; previousProgramInstanceId?: string | null }[];
  progression: ProgressionInput;
  readEvent: (eventId: string) => Promise<Record<string, unknown> | undefined>;
}, config: ProgressionV2Config) {
  const instances = new Map(input.instances.map(instance => [instance.programInstanceId, instance]));
  const retained = new Set<string>();
  let current = instances.get(input.activeProgramInstanceId);
  while (current && !retained.has(current.programInstanceId)) {
    retained.add(current.programInstanceId);
    const previousId = current.previousProgramInstanceId;
    if (!previousId) break;
    const key = `evolution:${previousId}:MOTIVATIONAL_RENEWAL`;
    if (current.programInstanceId === programInstanceIdForOperation(`activation:${key}`)) {
      const activationKey = `activation:${key}`;
      const event = await input.readEvent(lifecycleEventId('MOTIVATIONAL_RENEWAL_ACTIVATED', activationKey));
      if (!event || event.type !== 'MOTIVATIONAL_RENEWAL_ACTIVATED'
        || event.cycleId !== input.cycleId || event.programInstanceId !== current.programInstanceId
        || event.idempotencyKey !== activationKey) {
        // Never reopen a possibly consumed window when its ledger is incomplete.
        throw new Error('motivational_renewal_activation_event_invalid');
      }
      const progression = computeCycleProgression({
        ...input.progression,
        windows: input.progression.windows.filter(window => retained.has(window.programInstanceId)),
        executions: input.progression.executions.filter(execution =>
          typeof execution.programInstanceId === 'string' && retained.has(execution.programInstanceId)),
        scheduleEvents: input.progression.scheduleEvents.filter(event =>
          typeof event.programInstanceId === 'string' && retained.has(event.programInstanceId)),
      }, config);
      if (!progression) throw new Error('motivational_renewal_window_unavailable');
      return progression;
    }
    current = instances.get(previousId);
  }
  // No completed renewal: the first window is exactly the existing cycle window.
  return null;
}
