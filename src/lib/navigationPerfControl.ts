import { NAV_SCENARIOS, type NavScenario } from './navigationPerf';

/** Separate diagnostic namespace; never enqueues a product navigation intent. */
export function parseNavigationPerfControl(value: string): { action: 'start' | 'stop' | 'export'; scenario: NavScenario } | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'ajfit:' || url.hostname !== 'nav-perf' || url.username || url.password || url.port || url.hash) return null;
    const action = url.pathname.slice(1);
    if (action !== 'start' && action !== 'stop' && action !== 'export') return null;
    if ([...url.searchParams.keys()].some(key => key !== 'scenario') || url.searchParams.getAll('scenario').length > 1) return null;
    const scenario = url.searchParams.get('scenario') ?? 'warm';
    if (!NAV_SCENARIOS.includes(scenario as NavScenario)) return null;
    return { action, scenario: scenario as NavScenario };
  } catch { return null; }
}
