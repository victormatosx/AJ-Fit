import { useCallback, useEffect, useRef, useState } from 'react';

import { listHealthWeightSamples } from '../services/healthWeightSamples';
import type { HealthWeightSampleDoc } from '../types/healthWeightSync';
import { subscribeToHealthWeightRefresh } from './healthWeightRefreshBus';

export function useHealthWeightSamples(uid: string | null) {
  const [samples, setSamples] = useState<HealthWeightSampleDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [resolvedUid, setResolvedUid] = useState<string | null>(null);
  const resolvedUidRef = useRef<string | null>(null);
  const ownerUidRef = useRef(uid);
  ownerUidRef.current = uid;
  const inFlight = useRef<{ uid: string | null; promise: Promise<void> } | null>(null);
  const sequence = useRef(0);

  const refresh = useCallback((force = false): Promise<void> => {
    if (ownerUidRef.current !== uid) return Promise.resolve();
    // Mount and focus may ask for the same initial read in one commit.
    if (!force && inFlight.current?.uid === uid) return inFlight.current.promise;
    const request = ++sequence.current;
    const load = async () => {
      if (!uid) {
        setSamples([]);
        setError(null);
        setResolvedUid(null);
        resolvedUidRef.current = null;
        setLoading(false);
        return;
      }
      if (resolvedUidRef.current !== uid) {
        setSamples([]);
        setError(null);
        setLoading(true);
      }
      try {
        const next = await listHealthWeightSamples(uid);
        if (sequence.current !== request || ownerUidRef.current !== uid) return;
        setSamples(next);
        setError(null);
      } catch (cause) {
        if (sequence.current !== request || ownerUidRef.current !== uid) return;
        setError(cause instanceof Error ? cause : new Error('Failed to load imported weights'));
      } finally {
        if (sequence.current === request && ownerUidRef.current === uid) {
          resolvedUidRef.current = uid;
          setResolvedUid(uid);
          setLoading(false);
        }
      }
    };
    const promise = load();
    inFlight.current = { uid, promise };
    const release = () => { if (inFlight.current?.promise === promise) inFlight.current = null; };
    void promise.then(release, release);
    return promise;
  }, [uid]);

  useEffect(() => {
    void refresh();
    return () => {
      // This counter intentionally invalidates the latest request at cleanup.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      sequence.current++;
      inFlight.current = null;
    };
  }, [refresh]);

  useEffect(() => {
    if (!uid) return undefined;
    // A confirmed write must supersede any query started before that write.
    return subscribeToHealthWeightRefresh(uid, () => refresh(true));
  }, [refresh, uid]);

  const current = resolvedUid === uid;
  return {
    samples: current ? samples : [],
    loading: !current || loading,
    error: current ? error : null,
    refresh,
  };
}
