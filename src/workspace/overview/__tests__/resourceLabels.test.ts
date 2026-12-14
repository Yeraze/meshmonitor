/**
 * #6365 U21: every permission row in the Users matrix has an en.json label,
 * so no raw `workspace.users.resource.*` key reaches the screen.
 */
import { describe, it, expect } from 'vitest';
import type { TFunction } from 'i18next';
import en from '../../../../public/locales/en.json';
import { RESOURCES } from '../../../types/permission';
import { resourceLabel } from '../users/resourceLabels';

const dict = en as Record<string, string>;
const t = ((key: string) => dict[key] ?? key) as unknown as TFunction;

describe('resourceLabel', () => {
  it.each(RESOURCES.map((r) => r.id))('%s has a label', (id) => {
    expect(resourceLabel(t, id)).not.toMatch(/^workspace\.users\.resource\./);
  });
});
