/**
 * @vitest-environment jsdom
 *
 * #6365: the composer shows before a conversation is selected (the selection
 * waits for the first-unread read, and a DM for the poll too). Text typed in
 * that window was wiped when the selection landed: the draft is scoped to the
 * conversation, and its key went from `dm:` to `dm:<id>` (`ch:-1` to `ch:N` on
 * a channel), which reads as a switch. The text typed while opening stays; a
 * real switch to another conversation still clears it.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { renderChat } from './renderChat';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

/** Holds the first answer to `path` back until `release()`. */
function holdFirst(path: string) {
  const inner = vi.mocked(fetch).getMockImplementation()!;
  let n = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (String(url).includes(path) && n++ === 0) await gate;
    return inner(url, init);
  });
  return () => act(async () => {
    release();
    await new Promise((r) => setTimeout(r, 300));
  });
}

const composer = () => screen.getByRole('combobox') as HTMLTextAreaElement;

describe('text typed while a conversation opens', () => {
  it('a DM keeps it', async () => {
    renderChat(`/source/${SOURCE_IDS.g2}/dm/!a1b2c302`);
    const release = holdFirst('/api/poll');
    await waitFor(() => expect(composer()).toBeEnabled());
    fireEvent.change(composer(), { target: { value: 'typed while opening' } });
    await release();
    await waitFor(() => expect(screen.getByTestId('dm-header')).toBeInTheDocument());
    expect(composer().value).toBe('typed while opening');
  }, 30_000);

  it('a channel keeps it', async () => {
    renderChat(`/source/${SOURCE_IDS.g2}/channel/0`);
    const release = holdFirst('/api/messages/first-unread');
    await waitFor(() => expect(composer()).toBeEnabled());
    fireEvent.change(composer(), { target: { value: 'typed while opening' } });
    await release();
    await screen.findByText('Glyfada Beach checking in');
    expect(composer().value).toBe('typed while opening');
  }, 30_000);

  it('switching to another channel still clears it', async () => {
    renderChat(`/source/${SOURCE_IDS.g2}/channel/0`);
    await screen.findByText('Glyfada Beach checking in');
    await new Promise((r) => setTimeout(r, 300));
    fireEvent.change(composer(), { target: { value: 'meant for channel 0' } });
    const other = screen.getAllByRole('link').find((a) => /\/channel\/[1-7]$/.test(a.getAttribute('href') ?? ''));
    expect(other).toBeTruthy();
    fireEvent.click(other!);
    await waitFor(() => expect(composer().value).toBe(''));
  }, 30_000);

  it('a draft left from the last conversation is not carried into one still opening', async () => {
    renderChat(`/source/${SOURCE_IDS.g2}/dm/!a1b2c302`);
    await waitFor(() => expect(screen.getByTestId('dm-header')).toBeInTheDocument());
    await new Promise((r) => setTimeout(r, 300));
    fireEvent.change(composer(), { target: { value: 'meant for the DM' } });
    const release = holdFirst('/api/messages/first-unread');
    const channel = screen.getAllByRole('link').find((a) => /\/channel\/0$/.test(a.getAttribute('href') ?? ''));
    expect(channel).toBeTruthy();
    fireEvent.click(channel!);
    await waitFor(() => expect(composer()).toBeEnabled());
    fireEvent.change(composer(), { target: { value: `${composer().value} and more` } });
    await release();
    await screen.findByText('Glyfada Beach checking in');
    expect(composer().value).not.toContain('meant for the DM');
  }, 30_000);
});
