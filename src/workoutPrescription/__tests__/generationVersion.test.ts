import { describe, expect, it } from 'vitest';
import { generationVersionForActiveProgram, isLegacyGenerationVersion, resolveGenerationVersion } from '../generationVersion';
import { PRESCRIPTION_VERSIONS_V127 } from '../types';

describe('resolveGenerationVersion — Fase 11 cutover point', () => {
  it('defaults to v1.27 with no arguments (the only production-reachable call shape)', () => {
    expect(resolveGenerationVersion()).toBe('v1.27');
    expect(isLegacyGenerationVersion(resolveGenerationVersion())).toBe(false);
  });

  it('an explicit v2 override selects v2 — the single-point rollback path', () => {
    expect(resolveGenerationVersion('v2')).toBe('v2');
    expect(isLegacyGenerationVersion('v2')).toBe(true);
  });

  it('an explicit v1.27 override is a no-op (still v1.27)', () => {
    expect(resolveGenerationVersion('v1.27')).toBe('v1.27');
  });
});

/**
 * Etapa 2A (A4) — unlike `resolveGenerationVersion` (the global "what do we
 * generate brand-new content with today" default), this answers "what did
 * THIS specific active program actually run on", from its own sealed
 * `templateSourceVersion` — and must NEVER consult the global default,
 * which is exactly how a silent version migration would sneak in.
 */
describe('generationVersionForActiveProgram — a specific program never consults the global default', () => {
  it('a program sealed with the v1.27 marker resolves to v1.27', () => {
    expect(generationVersionForActiveProgram(PRESCRIPTION_VERSIONS_V127.templateLibrary)).toBe('v1.27');
  });

  it('a program sealed with the legacy v2 marker resolves to v2', () => {
    expect(generationVersionForActiveProgram('2.0.0')).toBe('v2');
  });

  it('an unknown, missing, or otherwise unrecognized marker safely falls back to v2 — never v1.27, never a crash', () => {
    // The fallback deliberately favors the pipeline that still depends on
    // Firestore-read templates (legacy) rather than silently assuming the
    // newer, Firestore-free one for data this function cannot positively
    // identify — never inventing a version it cannot prove.
    for (const unknown of ['3.0.0', '', 'v1.27', null, undefined, 42, {}] as const) {
      expect(generationVersionForActiveProgram(unknown)).toBe('v2');
    }
  });
});
