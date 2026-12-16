/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});

import { HopLimitPolicyFields } from './HopLimitPolicyFields';
import { EMPTY_HOP_LIMIT_POLICY_FORM } from './hopLimitPolicyForm';

describe('HopLimitPolicyFields', () => {
  it('keeps a space between the help sentence and the airtime guide link', () => {
    const { container } = render(<HopLimitPolicyFields value={EMPTY_HOP_LIMIT_POLICY_FORM} onChange={() => {}} />);
    expect(container.textContent).toContain('arrived with. How much airtime');
  });
});
