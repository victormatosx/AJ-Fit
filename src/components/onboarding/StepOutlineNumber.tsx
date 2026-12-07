import React from 'react';
import { View } from 'react-native';
import Svg, { Text as SvgText } from 'react-native-svg';
import { useTheme } from '../../theme';

/**
 * The funnel's oversized outlined step number, anchored to the top-right
 * corner behind everything and untouchable.
 *
 * Every screen in the funnel renders this one component rather than its own
 * copy of the markup, so the digit must be pixel-identical everywhere it
 * shows up. Three hand-maintained copies drifted apart once already.
 *
 * The presentation slides show the fixed "AJ" wordmark instead of a number
 * (see `OnboardingScreen`) since they're not questions; the real
 * questionnaire restarts at 01 on `name` and counts only the questions the
 * user actually answers (`computeOnboardingProgress`), so the number
 * reflects where each individual user is in *their* branch of the funnel,
 * not a fixed total.
 *
 * Sized so both digits are visible and only a small slice of the second one
 * is cropped by the right edge of the screen.
 */
const FONT_SIZE = 300;
const SVG_WIDTH = 380;
const SVG_HEIGHT = 300;

export function StepOutlineNumber({ value }: { value: number | string }) {
  const { theme } = useTheme();
  const isNumber = typeof value === 'number';
  const label = isNumber ? String(value).padStart(2, '0') : value;
  // The presentation's "AJ" wordmark reads better with a bolder outline than
  // the question steps' digits — it's a logotype, not a numeral, and the
  // thin stroke that works for straight digit strokes looks washed out on
  // its curves/counters.
  const strokeWidth = isNumber ? 1.5 : 4;
  return (
    <View pointerEvents="none" style={{ position: 'absolute', top: 14, right: -22, opacity: 0.25 }}>
      <Svg width={SVG_WIDTH} height={SVG_HEIGHT}>
        <SvgText
          x={SVG_WIDTH}
          y={SVG_HEIGHT * 0.85}
          fontFamily={theme.fonts.display}
          fontSize={FONT_SIZE}
          textAnchor="end"
          stroke={theme.colors.decorativeOutlineSoft}
          strokeWidth={strokeWidth}
          fill="none"
        >
          {label}
        </SvgText>
      </Svg>
    </View>
  );
}
