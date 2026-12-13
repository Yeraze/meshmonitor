/**
 * @vitest-environment jsdom
 *
 * #6805: a searchable node picker (Auto Traceroute's "Specific nodes", Time
 * Sync) filters by long name, short name or !id, shows the !id beside each
 * name, lists what was picked first, and keeps hidden picks when one is ticked.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { FieldRow } from '../../meshcore/automations/BuiltinPage';
import { matchOptions, type Field, type Option } from '../../meshcore/automations/builtins';

const OPTIONS: Option[] = [
  { value: '1', label: 'Alpha Base', hint: '!00000001', search: 'ALPH' },
  { value: '2', label: 'Bravo Hill', hint: '!0000abcd', search: 'BRAV' },
  { value: '3', label: 'Charlie Peak', hint: '!00000003', search: 'CHAR' },
];

const field = (searchable: boolean): Field => ({ kind: 'multi', key: 'nodeNums', label: 'Nodes', numeric: true, searchable, options: OPTIONS });

function renderPicker(value: number[], searchable = true) {
  const onChange = vi.fn();
  render(
    <MemoryRouter>
      <FieldRow field={field(searchable)} id="nodes" values={{ nodeNums: value }} readOnly={false} onChange={onChange} />
    </MemoryRouter>,
  );
  return { onChange };
}

const boxLabels = () => within(screen.getByRole('group')).getAllByRole('checkbox').map((c) => c.closest('label')!.textContent);

describe('matchOptions', () => {
  it('matches label, short name and !id, case-blind; a blank term keeps all', () => {
    expect(matchOptions(OPTIONS, '').map((o) => o.value)).toEqual(['1', '2', '3']);
    expect(matchOptions(OPTIONS, 'bravo').map((o) => o.value)).toEqual(['2']);
    expect(matchOptions(OPTIONS, ' char ').map((o) => o.value)).toEqual(['3']);
    expect(matchOptions(OPTIONS, 'ABCD').map((o) => o.value)).toEqual(['2']);
    expect(matchOptions(OPTIONS, 'zulu')).toEqual([]);
  });
});

describe('searchable node picker (#6805)', () => {
  it('filters the boxes as you type and says when nothing matches', () => {
    renderPicker([]);
    const search = screen.getByRole('searchbox');
    expect(boxLabels()).toHaveLength(3);
    fireEvent.change(search, { target: { value: 'abcd' } });
    expect(boxLabels()).toEqual(['Bravo Hill!0000abcd']);
    fireEvent.change(search, { target: { value: 'zulu' } });
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.getByText('workspace.automations.no_nodes_match')).toBeInTheDocument();
  });

  it('lists what was picked first', () => {
    renderPicker([3]);
    expect(boxLabels()[0]).toBe('Charlie Peak!00000003');
  });

  it('keeps picks the search hides when another is ticked', () => {
    const { onChange } = renderPicker([1]);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'charlie' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Charlie Peak/ }));
    expect(onChange).toHaveBeenCalledWith([1, 3]);
  });

  it('a list that is not searchable has no search box', () => {
    renderPicker([], false);
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(boxLabels()).toHaveLength(3);
  });
});
