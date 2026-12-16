/**
 * @vitest-environment jsdom
 *
 * #6365 UI verify fixes: a step search with no match says so (U12); an empty
 * node picker names nodes (U13); Templates only for automations:read (U28);
 * a run names its device and uses the viewer's time format (U35); an unknown
 * rule has a way back to the list (U41).
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import WhenSheet from '../WhenSheet';
import { FieldRow } from '../../meshcore/automations/BuiltinPage';
import { ENGINE } from '../engineRules';
import { READ_ONLY, renderRules, settle } from './renderRules';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./socketMock')).socketMock(orig));

const NO_AUTOMATIONS = { global: { messages: { read: true, write: false } }, bySource: {} } as never;

describe('U12: the step picker search', () => {
  it('says when nothing matches', () => {
    render(<WhenSheet kind="when" open onClose={vi.fn()} onPick={vi.fn()} />);
    expect(screen.queryByText('workspace.automations.no_match')).toBeNull();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzzz-no-such-trigger' } });
    expect(screen.getByText('workspace.automations.no_match')).toBeInTheDocument();
  });
});

describe('U13: an empty node picker', () => {
  it('says no nodes, not no channels', () => {
    render(
      <MemoryRouter>
        <FieldRow field={{ kind: 'multi', key: 'nodeNums', label: 'Nodes', numeric: true, searchable: true, options: [] }} id="nodes" values={{ nodeNums: [] }} readOnly={false} onChange={vi.fn()} />
      </MemoryRouter>,
    );
    expect(screen.getByText('workspace.automations.no_nodes')).toBeInTheDocument();
    expect(screen.queryByText('meshcore.automation.timers.no_channels')).toBeNull();
  });
});

describe('U28: Templates', () => {
  it('a reader with automations:read gets the Templates button', async () => {
    renderRules(ENGINE, { permissions: READ_ONLY });
    expect(await screen.findByRole('link', { name: 'Templates' })).toBeInTheDocument();
  });

  it('without automations:read there is no Templates button', async () => {
    renderRules(ENGINE, { permissions: NO_AUTOMATIONS });
    await settle(200);
    expect(screen.queryByRole('link', { name: 'Templates' })).toBeNull();
  });

  it('without automations:read the gallery shows the denied view, no Use template', async () => {
    renderRules(`${ENGINE}/templates`, { permissions: NO_AUTOMATIONS });
    await settle(200);
    expect(screen.queryByRole('link', { name: 'Use template' })).toBeNull();
    expect(screen.getByText(/permission/i)).toBeInTheDocument();
  });
});

describe('U35: a run\'s details', () => {
  it('names the device, not its id, and formats the time with the viewer\'s date format', async () => {
    renderRules('/automations/e3/runs');
    fireEvent.click(await screen.findByRole('button', { name: 'Nikos T-Echo: “!wx marousi”' }));
    const detail = screen.getByText('Trigger payload').closest('div') as HTMLElement;
    const line = within(detail).getByText(/Station G2/);
    expect(line.textContent).not.toContain('src-g2');
    // Default preferences: MM/DD/YYYY and 24-hour, as formatDateTime writes them.
    expect(line.textContent).toMatch(/\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
  });
});

describe('U41: an unknown rule', () => {
  it('shows Not found with a link back to the list', async () => {
    renderRules('/automations/no-such-rule');
    const title = await screen.findByText('Not found');
    const page = title.parentElement!.parentElement as HTMLElement;
    expect(within(page).getByRole('link', { name: /Automations/ })).toHaveAttribute('href', ENGINE);
  });
});
