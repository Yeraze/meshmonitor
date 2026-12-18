/**
 * @vitest-environment jsdom
 *
 * The translate sheet's character and byte counter comes from en.json with a
 * plural for the character count (#6365), not a hardcoded English string.
 */
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWorkspace } from '../../test/renderWorkspace';
import TranslateComposerSheet from '../TranslateComposerSheet';

describe('translate sheet counter', () => {
  it('counts many characters with the plural form', async () => {
    renderWorkspace(<TranslateComposerSheet initialText="héllo" onApply={vi.fn()} onClose={vi.fn()} />);
    expect(await screen.findByText('5 chars • 6 / 200 bytes')).toBeInTheDocument();
  });

  it('counts one character with the singular form', async () => {
    renderWorkspace(<TranslateComposerSheet initialText="a" onApply={vi.fn()} onClose={vi.fn()} />);
    expect(await screen.findByText('1 char • 1 / 200 bytes')).toBeInTheDocument();
  });
});
