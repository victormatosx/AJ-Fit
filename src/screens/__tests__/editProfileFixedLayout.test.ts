import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const screen = readFileSync(new URL('../EditProfileScreen.tsx', import.meta.url), 'utf8');

describe('EditProfileScreen accessible scrolling layout', () => {
  it('keeps the form and save action together in the safe-area scroll view', () => {
    const scrollStart = screen.indexOf('<ScrollView');
    const scrollEnd = screen.indexOf('</ScrollView>', scrollStart);
    expect(scrollStart).toBeGreaterThan(-1);
    expect(screen.indexOf('<View style={styles.footer}>', scrollStart)).toBeLessThan(scrollEnd);
    expect(screen.slice(scrollStart, scrollEnd)).toContain('keyboardShouldPersistTaps="handled"');
    expect(screen).toContain('contentContainerStyle={styles.contentContainer}');
    expect(screen).toContain('<SafeAreaView style={styles.safeArea}');
    expect(screen).toContain("edges={['top', 'bottom']}");
    expect(screen).toContain('<View style={styles.footer}>');
    expect(screen).toContain('styles.saveButton');
  });

  it('lets the form grow for small screens and keeps the save action after the fields', () => {
    expect(screen).toContain('content: {\n    flex: 1,');
    expect(screen).toContain('footer: {\n    minHeight: 62,');
    expect(screen).toContain('paddingTop: 16');
    expect(screen).not.toContain('minHeight: 120');
    expect(screen.indexOf('styles.securityNote')).toBeGreaterThan(-1);
    expect(screen.indexOf('<View style={styles.footer}>')).toBeGreaterThan(screen.indexOf('styles.securityNote'));
  });
});
