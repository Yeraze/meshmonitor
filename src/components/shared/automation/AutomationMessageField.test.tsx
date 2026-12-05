/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../../test/mockI18n');
  return createReactI18nextMock();
});

import { AutomationMessageField } from './AutomationMessageField';

const counter = () => document.querySelector('[aria-live]')?.textContent ?? '';

describe('AutomationMessageField (#6702)', () => {
  it('counts UTF-8 bytes, not characters', () => {
    render(<AutomationMessageField id="m" value="héllo 👋" onChange={() => {}} maxBytes={200} />);
    // h é(2) l l o space 👋(4) = 11 bytes
    expect(counter()).toContain('11 / 200 bytes');
  });

  it('counts countText instead of the raw template when given', () => {
    render(
      <AutomationMessageField id="m" value="Hi {NAME}" onChange={() => {}} maxBytes={160} countText="Hi Alice" countNote="sample" />,
    );
    expect(counter()).toBe('8 / 160 bytes (sample)');
  });

  it('warns when the message is over the cap', () => {
    render(<AutomationMessageField id="m" value={'x'.repeat(161)} onChange={() => {}} maxBytes={160} />);
    expect(counter()).toMatch(/161 \/ 160 bytes.*cut off/);
  });

  it('marks the counter near the cap at 90%', () => {
    render(<AutomationMessageField id="m" value={'x'.repeat(144)} onChange={() => {}} maxBytes={160} />);
    expect(document.querySelector('[aria-live]')?.className).toContain('near');
    expect(counter()).not.toContain('cut off');
  });

  it('renders a textarea with no character cap and reports edits', () => {
    const onChange = vi.fn();
    render(<AutomationMessageField id="m" value="" onChange={onChange} maxBytes={160} />);
    const box = document.getElementById('m') as HTMLTextAreaElement;
    expect(box.tagName).toBe('TEXTAREA');
    expect(box.hasAttribute('maxlength')).toBe(false);
    fireEvent.change(box, { target: { value: 'hey' } });
    expect(onChange).toHaveBeenCalledWith('hey');
  });
});
