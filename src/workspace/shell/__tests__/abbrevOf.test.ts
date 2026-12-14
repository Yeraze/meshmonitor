/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from 'vitest';
import { abbrevOf } from '../useWorkspaceSources';

describe('abbrevOf (U40)', () => {
  it.each([
    ['Reticulum (offline)', 'RO'],
    ['Station G2', 'SG'],
    ['Heltec', 'HE'],
    ['(Rooftop) RAK', 'RR'],
    ['--', '?'],
  ])('%s → %s', (name, abbrev) => expect(abbrevOf(name)).toBe(abbrev));
});
