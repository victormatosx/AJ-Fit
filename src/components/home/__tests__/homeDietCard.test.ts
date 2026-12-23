import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * "DIETA · HOJE" on the Home — presentation only. This pins the layout of the
 * delivered design. Source-level checks, same convention as the other screen
 * guards (no RN renderer in this project).
 */
const SOURCE = readFileSync('src/components/home/HomeDietCard.tsx', 'utf8');
const between = (from: string, to: string) => {
  const start = SOURCE.indexOf(from);
  expect(start, `missing ${from}`).toBeGreaterThan(-1);
  const end = SOURCE.indexOf(to, start + from.length);
  expect(end, `missing ${to}`).toBeGreaterThan(start);
  return SOURCE.slice(start, end);
};

describe('container', () => {
  it('has no card and no background: a hairline on top, 32px below the content above, 24px of padding', () => {
    const container = between('/* container */', '{/* header */}');
    expect(container).toContain('marginTop: 32');
    expect(container).toContain('paddingTop: 24');
    expect(container).toContain('borderTopWidth: 1');
    expect(container).toContain('borderTopColor: NU.hairline');
    expect(container).not.toContain('backgroundColor');
    expect(container).not.toContain('borderRadius');
  });

  it('defines no horizontal padding: the Home\'s own gutter provides it', () => {
    expect(SOURCE).not.toContain('paddingHorizontal');
    expect(SOURCE).not.toContain('marginHorizontal');
  });
});

describe('header', () => {
  const header = () => between('{/* header */}', '{/* kcal */}');

  it('puts the mono legend on the left and "Ver dieta ›" on the right, aligned by baseline', () => {
    expect(header()).toContain("justifyContent: 'space-between'");
    expect(header()).toContain("alignItems: 'baseline'");
    expect(header()).toContain("t('home.todayBlock.title')");
    expect(header()).toContain("fontFamily: 'JetBrainsMono_400Regular'");
    expect(header()).toContain('fontSize: 11');
    expect(header()).toContain('letterSpacing: 1.6');
    expect(header()).toContain('color: NU.legend');
    expect(header()).toContain("textTransform: 'uppercase'");
  });

  it('"Ver dieta" runs the action it is given, in blue Archivo 600 13 with a 13px chevron and a 4px gap', () => {
    expect(header()).toContain('onPress={onOpenDiet}');
    expect(header()).toContain("t('home.todayBlock.viewDiet')");
    expect(header()).toContain("fontFamily: 'Archivo_600SemiBold'");
    expect(header()).toContain('fontSize: 13');
    expect(header()).toContain('color: NU.blueHi');
    expect(header()).toContain('gap: 4');
    expect(header()).toContain('<Icon name="chevron-right" size={13} color={NU.blueHi} stroke={1.7} />');
    expect(header()).toContain('accessibilityRole="button"');
  });
});

describe('kcal', () => {
  const kcal = () => between('{/* kcal */}', '{/* bar */}');

  it('shows what was consumed in big Anton 44 and the goal beside it, baseline-aligned, 16px under the header', () => {
    expect(kcal()).toContain('marginTop: 16');
    expect(kcal()).toContain("alignItems: 'baseline'");
    expect(kcal()).toContain('gap: 8');
    expect(kcal()).toContain("fontFamily: 'Anton_400Regular'");
    expect(kcal()).toContain('fontSize: 44');
    expect(kcal()).toContain('letterSpacing: 0.5');
    expect(kcal()).toContain('color: NU.white');
    expect(kcal()).toContain('{number(consumedKcal)}');
    expect(kcal()).toContain("/ {number(targetKcal)} {t('units.kcal')}");
    expect(kcal()).toContain('fontSize: 14');
    expect(kcal()).toContain('color: NU.faint');
  });

  it('derives the Anton line height from the project helper (the font clips on iPhone with a tight one)', () => {
    expect(kcal()).toContain('lineHeight: displayLineHeight(44)');
    expect(kcal()).not.toMatch(/lineHeight: \d/);
  });
});

describe('stacked macro bar', () => {
  const bar = () => between('{/* bar */}', '{/* macros */}');

  it('is a 10px track with radius 5 that clips its content, on the track color, 16px under the kcal', () => {
    expect(bar()).toContain('height: 10');
    expect(bar()).toContain('borderRadius: 5');
    expect(bar()).toContain("overflow: 'hidden'");
    expect(bar()).toContain('backgroundColor: NU.track');
    expect(bar()).toContain('marginTop: 16');
  });

  it('lays protein, carbs and fat side by side with a 3px gap, each sized by dietBarSegments', () => {
    expect(SOURCE).toContain('const segments = dietBarSegments(consumed, targetKcal);');
    expect(bar()).toContain("flexDirection: 'row'");
    expect(bar()).toContain('gap: 3');
    expect(bar()).toContain('width: `${segments[key]}%`');
    expect(SOURCE).toContain("const MACRO_ORDER = ['protein', 'carbs', 'fat'] as const;");
  });

  it('uses the design colors: protein #4da3ff, carbs #8fd0ff, fat #7c8cff', () => {
    expect(SOURCE).toContain('protein: NU.blueHi');
    expect(SOURCE).toContain("carbs: '#8fd0ff'");
    expect(SOURCE).toContain("fat: '#7c8cff'");
  });

  it('enters growing from the left: 1.1 s, 0.15 s delay, cubic-bezier(.2,.8,.2,1)', () => {
    expect(SOURCE).toContain('const GROW_DURATION_MS = 1100;');
    expect(SOURCE).toContain('const GROW_DELAY_MS = 150;');
    expect(SOURCE).toContain('toValue: 1');
    expect(SOURCE).toContain('duration: GROW_DURATION_MS');
    expect(SOURCE).toContain('delay: GROW_DELAY_MS');
    expect(SOURCE).toContain('Easing.bezier(0.2, 0.8, 0.2, 1)');
    expect(SOURCE).toContain("outputRange: ['0%', '100%']");
    expect(bar()).toContain('width: barWidth');
    // Animating `width` is a layout property: it cannot use the native driver.
    expect(SOURCE).toContain('useNativeDriver: false');
  });

  it('shows the bar already full with "Reduce Motion" on, and only plays while the screen is the visible one', () => {
    expect(SOURCE).toContain('useReducedMotionPreference()');
    expect(SOURCE).toContain('grow.setValue(1)');
    expect(SOURCE).toContain('useIsScreenActive()');
  });

  it('is announced as a progress summary, using the existing strings', () => {
    expect(bar()).toContain('accessible');
    expect(bar()).toContain('accessibilityRole="progressbar"');
    expect(bar()).toContain("t('home.summary.kcalGoal')");
    expect(bar()).toContain("t('home.summary.of')");
  });
});

describe('macros grid', () => {
  const grid = () => between('{/* macros */}', '{/* next meal */}');

  it('is three equal columns with a 12px gap, 16px under the bar', () => {
    expect(grid()).toContain("flexDirection: 'row'");
    expect(grid()).toContain('gap: 12');
    expect(grid()).toContain('marginTop: 16');
    expect(grid()).toContain('flex: 1');
    expect(grid()).toContain('minWidth: 0');
  });

  it('heads each column with an 8x8 swatch (radius 2) in the macro color and the macro name', () => {
    expect(grid()).toContain('width: 8');
    expect(grid()).toContain('height: 8');
    expect(grid()).toContain('borderRadius: 2');
    expect(grid()).toContain('backgroundColor: MACRO_COLOR[key]');
    expect(grid()).toContain('t(`home.todayBlock.macros.${key}`)');
    expect(grid()).toContain('fontSize: 12');
    expect(grid()).toContain('gap: 6');
  });

  it('prints consumed in white Archivo 600 15 and "/ goal g" muted Archivo 400 13, on one line', () => {
    expect(grid()).toContain('numberOfLines={1}');
    expect(grid()).toContain('marginTop: 5');
    expect(grid()).toContain('fontSize: 15');
    expect(grid()).toContain("fontFamily: 'Archivo_600SemiBold'");
    expect(grid()).toContain('{number(consumed[key])}');
    expect(grid()).toContain("{' '}/ {number(target[key])}{t('units.gramsShort')}");
    expect(grid()).toContain('fontSize: 13');
    expect(grid()).toContain("fontFamily: 'Archivo_400Regular'");
  });
});

describe('next meal', () => {
  const next = () => between('{/* next meal */}', '/* status */');

  it('is separated by a hairline: 20px below the grid, 18px of padding, centered row with a 14px gap', () => {
    expect(next()).toContain('marginTop: 20');
    expect(next()).toContain('paddingTop: 18');
    expect(next()).toContain('borderTopWidth: 1');
    expect(next()).toContain('borderTopColor: NU.hairline');
    expect(next()).toContain("alignItems: 'center'");
    expect(next()).toContain('gap: 14');
  });

  it('shows "Próxima · {slot}", the meal name and its kcal', () => {
    expect(next()).toContain("t('home.todayBlock.nextWithSlot', { slot: nextMeal.slotLabel })");
    expect(next()).toContain('{nextMeal ? nextMeal.name : t(\'home.todayBlock.registerExtra\')}');
    expect(next()).toContain('{number(nextMeal.kcal)} {t(\'units.kcal\')}');
    expect(next()).toContain('lineHeight: 21');
    expect(next()).toContain('fontSize: 16');
    expect(next()).toContain('fontSize: 12.5');
  });

  it('has the "all registered" variant, without the kcal line', () => {
    expect(next()).toContain("t('home.todayBlock.allLogged')");
    expect(next()).toContain("t('home.todayBlock.registerExtra')");
    expect(next()).toContain('{nextMeal ? (');
  });

  it('ends with the round white "+" (48x48) running the action it is given', () => {
    expect(next()).toContain('width: 48');
    expect(next()).toContain('height: 48');
    expect(next()).toContain('borderRadius: 24');
    expect(next()).toContain('backgroundColor: NU.white');
    expect(next()).toContain('<Icon name="plus" size={20} color={NU.bg} stroke={2.4} />');
    expect(next()).toContain('onPress={onLogMeal}');
    expect(next()).toContain("accessibilityLabel={t('registerMeal.fab')}");
    expect(next()).toContain("shadowColor: '#fff'");
    expect(next()).toContain('shadowOpacity: 0.12');
    expect(next()).toContain('shadowRadius: 9');
    expect(next()).toContain('scale: 0.94');
  });
});

describe('status mode (loading, no plan, generating, error)', () => {
  const status = () => SOURCE.slice(SOURCE.indexOf('/* status */'));

  it('keeps the same container and legend, then the message and, if given, a spinner or one action', () => {
    expect(status()).toContain("t('home.todayBlock.title')");
    expect(status()).toContain('{props.message}');
    expect(status()).toContain('<ActivityIndicator');
    expect(status()).toContain('onPress={props.onAction}');
    expect(status()).toContain('{props.actionLabel}');
    expect(status()).toContain('fontSize: 16');
    expect(status()).toContain('lineHeight: 22');
  });
});

describe('only theme tokens for the shared colors', () => {
  it('takes white/muted/hairline/blue/background from the NU palette instead of repeating literals', () => {
    expect(SOURCE).not.toMatch(/rgba\(255,\s*255,\s*255/);
    expect(SOURCE).not.toContain("'#4da3ff'");
    expect(SOURCE).not.toContain("'#020010'");
  });
});
