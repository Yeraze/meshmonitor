/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi } from 'vitest';
import { render as rtlRender, screen, fireEvent } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import en from '../../../public/locales/en.json';
import SourceMultiSelect from './SourceMultiSelect';

// The real English copy, plurals included (#6365): the global mock returns keys.
const i18n = createInstance();
void i18n.init({
  lng: 'en',
  resources: { en: { translation: en } },
  initAsync: false,
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});
const render = (ui: React.ReactElement) => rtlRender(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);

const sources = [
  { id: 'a', name: 'A' },
  { id: 'b', name: 'B' },
  { id: 'c', name: 'C' },
];

describe('SourceMultiSelect', () => {
  it('shows "All sources (N)" when value is empty', () => {
    render(<SourceMultiSelect sources={sources} value={[]} onChange={() => {}} />);
    expect(screen.getByRole('button', { name: /all sources/i })).toHaveTextContent('All sources (3)');
  });

  it('shows count when sources are selected', () => {
    render(<SourceMultiSelect sources={sources} value={['a', 'b']} onChange={() => {}} />);
    expect(screen.getByRole('button')).toHaveTextContent('2 sources');
  });

  it('says "1 source" for one selected source', () => {
    render(<SourceMultiSelect sources={sources} value={['a']} onChange={() => {}} />);
    expect(screen.getByRole('button')).toHaveTextContent(/^1 source$/);
  });

  it('toggles a source on checkbox click', () => {
    const onChange = vi.fn();
    render(<SourceMultiSelect sources={sources} value={['a']} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(screen.getByLabelText('B'));
    expect(onChange).toHaveBeenCalledWith(['a', 'b']);
  });

  it('Clear empties the selection', () => {
    const onChange = vi.fn();
    render(<SourceMultiSelect sources={sources} value={['a']} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onChange).toHaveBeenCalledWith([]);
  });
});
