/** Presentation only: keep the real percentage for color and let NuRing clamp the arc. */
export function calorieRingPresentation(
  consumed: number,
  goal: number,
  colors: { white: string; blue: string; yellow: string; danger: string },
) {
  const ratio = Number.isFinite(consumed) && consumed >= 0 && Number.isFinite(goal) && goal > 0
    ? consumed / goal
    : 0;
  const pct = Number.isFinite(ratio * 100) ? ratio * 100 : 0;
  if (pct > 0 && ratio >= 1.2) return { pct, color: colors.danger };
  if (pct > 0 && ratio > 1) {
    return { pct, color: mixHexColors(colors.yellow, colors.danger, (ratio - 1) / 0.2) };
  }
  if (pct > 0 && ratio >= 0.8) return { pct, color: colors.blue };
  return { pct, color: mixHexColors(colors.white, colors.blue, pct / 80) };
}

function mixHexColors(start: string, end: string, mix: number) {
  return `#${[1, 3, 5].map((offset) => {
    const from = parseInt(start.slice(offset, offset + 2), 16);
    const to = parseInt(end.slice(offset, offset + 2), 16);
    return Math.round(from + (to - from) * mix).toString(16).padStart(2, '0');
  }).join('')}`;
}
