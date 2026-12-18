import { memo, useEffect, useState } from 'react';
import { AppState, Text, View } from 'react-native';
import { useTheme } from '../../theme';
import { displayLineHeight } from '../../theme/tokens';
import { MonoLabel } from '../ui/Display';
import { SegBar } from '../ui/SegBar';
import { computeWorkoutElapsedSeconds } from '../../lib/workoutSessionTimer';
import { computeRemainingSeconds, computeRestProgress, type ActiveRest } from '../../lib/restTimer';
import { NAV_PERF_BUILD, navigationPerf } from '../../lib/navigationPerf';

const fmt = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
function useClock(source: 'session-tick' | 'rest-tick', active: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    const tick = () => {
      if (NAV_PERF_BUILD) navigationPerf.work('execution', source);
      setNow(Date.now());
    };
    tick();
    const timer = setInterval(() => { if (AppState.currentState === 'active') tick(); }, 1000);
    const listener = AppState.addEventListener('change', state => { if (state === 'active') tick(); });
    return () => { clearInterval(timer); listener.remove(); };
  }, [active, source]);
  return now;
}
export const WorkoutSessionClock = memo(function WorkoutSessionClock({ startedAt, active }: {
  startedAt: number | null | undefined; active: boolean;
}) {
  const { theme } = useTheme();
  const now = useClock('session-tick', active);
  return <MonoLabel color={theme.colors.primaryEmphasis}>{fmt(computeWorkoutElapsedSeconds(startedAt ?? now, now))}</MonoLabel>;
});

export const WorkoutRestClock = memo(function WorkoutRestClock({ rest, active }: { rest: ActiveRest | null; active: boolean }) {
  const { theme } = useTheme();
  const now = useClock('rest-tick', active);
  return <>
    <Text style={{ fontFamily: theme.fonts.display, fontSize: 104, color: theme.colors.textPrimary,
      lineHeight: displayLineHeight(104), transform: [{ skewX: '-8deg' }] }}>
      {fmt(rest ? computeRemainingSeconds(rest, now) : 0)}
    </Text>
    <View style={{ width: 220, marginTop: 22 }}><SegBar value={rest ? computeRestProgress(rest, now) : 0} segs={14} /></View>
  </>;
});
