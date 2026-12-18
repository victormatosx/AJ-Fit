import type { onSnapshot } from 'firebase/firestore';
import { NAV_PERF_BUILD, navigationPerf, type NavScreen, type NavSource } from './navigationPerf';

/** Transparent SDK observers. No extra request, retry, cache or unsubscribe policy.
 * Counts SDK dispatches/callbacks, NOT billable reads or network requests.
 * SDK references and snapshots never enter the recorder.
 */
export function instrumentFirestoreRead<F extends (...args: never[]) => unknown>(source: NavSource, owner: NavScreen | undefined, sdk: F): F {
    if (!NAV_PERF_BUILD) return sdk;
    return new Proxy(sdk, {
      apply(target, thisArg, args) {
        if (!navigationPerf.isRecording()) return Reflect.apply(target, thisArg, args);
        const op = navigationPerf.operation(source, owner);
        try {
          const result = Reflect.apply(target, thisArg, args) as Promise<unknown>;
          return result.then(value => { op?.result(); return value; }, error => { op?.result(true); throw error; });
        } catch (error) { op?.result(true); throw error; }
      },
    });
}

export function instrumentFirestoreSnapshot(source: NavSource, owner: NavScreen | undefined, sdk: typeof onSnapshot): typeof onSnapshot {
  return !NAV_PERF_BUILD ? sdk : new Proxy(sdk, {
    apply(target, thisArg, original) {
      const op = navigationPerf.operation(source, owner, true);
      const args = original.slice();
      // SDK accepts callbacks OR an observer, with optional options first.
      let callbacks = 0;
      for (let i = 1; i < args.length; i++) {
        if (typeof args[i] === 'function') {
          const callback = args[i] as (...values: unknown[]) => unknown;
          const errorCallback = callbacks++ === 1;
          args[i] = (...values: unknown[]) => {
            op?.result(errorCallback);
            if (!navigationPerf.isRecording()) return callback(...values);
            const started = navigationPerf.clock();
            try { return callback(...values); } finally { op?.callback(navigationPerf.clock() - started); }
          };
        } else if (args[i] && typeof args[i] === 'object' && ['next', 'error', 'complete'].some(key => key in args[i])) {
          const observer = args[i];
          const wrapped = { ...observer };
          for (const key of ['next', 'error', 'complete']) {
            if (typeof observer[key] !== 'function') continue;
            wrapped[key] = (...values: unknown[]) => {
              if (key !== 'complete') op?.result(key === 'error');
              if (!navigationPerf.isRecording()) return observer[key].apply(observer, values);
              const started = navigationPerf.clock();
              try { return observer[key].apply(observer, values); } finally { op?.callback(navigationPerf.clock() - started); }
            };
          }
          args[i] = wrapped;
        }
      }
      try {
        const stop = Reflect.apply(target, thisArg, args) as () => void;
        let stopped = false;
        return () => { if (!stopped) { stopped = true; op?.stop(); } return stop(); };
      } catch (error) { op?.result(true); op?.stop(); throw error; }
    },
  });
}
