import { useEffect } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { useAuth } from '../../state/AuthContext';
import { NAV_PERF_BUILD, navigationPerf, type NavScenario } from '../../lib/navigationPerf';
import { parseNavigationPerfControl } from '../../lib/navigationPerfControl';

function EnabledNavigationPerfRuntime() {
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  useEffect(() => {
    // Diagnostics never retain the identity, and cannot span an account change.
    navigationPerf.reset();
    // Lazy native modules: ordinary bundles never initialize diagnostic file/sharing APIs.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { File, Paths } = require('expo-file-system') as typeof import('expo-file-system');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Sharing = require('expo-sharing') as typeof import('expo-sharing');
    const file = new File(Paths.cache, 'navigation-performance.json');
    const removeExport = () => { try { if (file.exists) file.delete(); } catch { /* best-effort cache cleanup */ } };
    removeExport();
    let live = true;
    let exporting = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = (scenario: NavScenario = 'cold') => {
      if (timer) clearTimeout(timer);
      navigationPerf.start({ scenario, build: __DEV__ ? 'development' : 'release',
        platform: Platform.OS === 'ios' || Platform.OS === 'android' || Platform.OS === 'web' ? Platform.OS : 'other' });
      timer = setTimeout(() => navigationPerf.stop(), 180000);
    };
    const exportCapture = async () => {
      if (exporting || !live) return;
      exporting = true;
      navigationPerf.stop();
      if (timer) clearTimeout(timer);
      try {
        // Explicit tester command only. Nothing is sent automatically.
        file.write(JSON.stringify(navigationPerf.snapshot()));
        const canShare = await Sharing.isAvailableAsync();
        if (live && canShare) {
          await Sharing.shareAsync(file.uri, { mimeType: 'application/json', UTI: 'public.json', dialogTitle: 'AJ Fit — navigation profiling' });
        }
      } catch { console.warn('[nav-perf] Export unavailable; use __AJFIT_NAV_PERF__.snapshot() in the debugger.'); }
      finally { exporting = false; }
    };
    const control = (url: string) => {
      const command = parseNavigationPerfControl(url);
      if (!command || !live) return;
      if (command.action === 'start') start(command.scenario);
      else if (command.action === 'stop') { navigationPerf.stop(); if (timer) clearTimeout(timer); }
      else void exportCapture();
    };
    const api = { start, stop: () => { navigationPerf.stop(); if (timer) clearTimeout(timer); }, snapshot: () => navigationPerf.snapshot(), export: exportCapture };
    const target = globalThis as typeof globalThis & { __AJFIT_NAV_PERF__?: typeof api };
    target.__AJFIT_NAV_PERF__ = api;
    const links = Linking.addEventListener('url', ({ url }) => control(url));
    const state = AppState.addEventListener('change', next => navigationPerf.foreground(next === 'active'));
    if (process.env.EXPO_PUBLIC_NAV_PERF_AUTOSTART === '1') start();
    void Linking.getInitialURL().then(url => { if (url && live) control(url); }).catch(() => {});
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      links.remove(); state.remove();
      if (target.__AJFIT_NAV_PERF__ === api) delete target.__AJFIT_NAV_PERF__;
      navigationPerf.reset(); removeExport();
    };
  }, [uid]);
  return null;
}

/** No subscriptions, auth consumption, files or timers in ordinary bundles. */
export const NavigationPerfRuntime = NAV_PERF_BUILD ? EnabledNavigationPerfRuntime : () => null;
