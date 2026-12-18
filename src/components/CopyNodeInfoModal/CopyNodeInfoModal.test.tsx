/**
 * @vitest-environment jsdom
 *
 * CopyNodeInfoModal — the user's field selection must survive parent
 * re-renders that pass equal-but-new `currentNode` / `preselectFields`
 * values (#6772).
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});

vi.mock('../../services/api', () => ({
  __esModule: true,
  default: { get: vi.fn(), post: vi.fn(), getBaseUrl: vi.fn().mockResolvedValue('') },
}));

const csrfFetch = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/useCsrfFetch', () => ({
  useCsrfFetch: () => csrfFetch,
}));

vi.mock('../../contexts/SourceContext', () => ({
  useSource: () => ({ sourceId: 'target-src', sourceName: 'Target' }),
}));

import api from '../../services/api';
import { CopyNodeInfoModal } from './CopyNodeInfoModal';

const donorNode = {
  nodeNum: 1234,
  nodeId: '!000004d2',
  longName: 'Donor Long',
  shortName: 'DNR',
  hwModel: 9,
  role: 1,
  macaddr: null,
  publicKey: null,
  hasPKC: null,
  firmwareVersion: '2.7.0',
  updatedAt: 1_700_000_000_000,
  lastHeard: null,
};

const makeCurrent = () => ({
  longName: 'Old Long',
  shortName: 'OLD',
  hwModel: null,
  role: null,
  macaddr: null,
  publicKey: null,
  hasPKC: null,
  firmwareVersion: null,
});

function renderModal(preselectFields?: string[]) {
  const props = {
    isOpen: true,
    nodeNum: 1234,
    onClose: () => {},
    onCopied: () => {},
  };
  const view = render(
    <CopyNodeInfoModal {...props} currentNode={makeCurrent()} preselectFields={preselectFields ? [...preselectFields] : null} />,
  );
  const rerender = () =>
    view.rerender(
      <CopyNodeInfoModal {...props} currentNode={makeCurrent()} preselectFields={preselectFields ? [...preselectFields] : null} />,
    );
  return { rerender };
}

describe('CopyNodeInfoModal selection (#6772)', () => {
  beforeEach(() => {
    vi.mocked(api.get).mockResolvedValue({
      data: {
        candidates: [{
          sourceId: 'donor-src', sourceName: 'Donor', sourceType: 'meshtastic_tcp',
          node: donorNode, fieldsFilled: 5, totalFields: 8,
        }],
        target: null,
      },
    });
  });

  it('keeps an unchecked field unchecked when re-rendered with an equal new currentNode', async () => {
    const { rerender } = renderModal();
    const longName = await screen.findByRole('checkbox', { name: 'Long Name' });
    // The default selection lands one commit after the rows render.
    await waitFor(() => expect(longName).toBeChecked());

    await userEvent.click(longName);
    expect(longName).not.toBeChecked();

    rerender();
    rerender();
    expect(screen.getByRole('checkbox', { name: 'Long Name' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Short Name' })).toBeChecked();
  });

  it('keeps the selection when re-rendered with an equal new preselectFields array', async () => {
    const { rerender } = renderModal(['longName', 'shortName']);
    const shortName = await screen.findByRole('checkbox', { name: 'Short Name' });
    await waitFor(() => expect(shortName).toBeChecked());
    expect(screen.getByRole('checkbox', { name: 'Hardware Model' })).not.toBeChecked();

    await userEvent.click(shortName);
    expect(shortName).not.toBeChecked();

    rerender();
    expect(screen.getByRole('checkbox', { name: 'Short Name' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Long Name' })).toBeChecked();
  });
});

describe('CopyNodeInfoModal — lookup-only key conflict (#6800 Phase 2)', () => {
  const lookupCandidate = {
    sourceId: 'lookup-src', sourceName: 'CA feed', sourceType: 'mqtt_bridge',
    node: { ...donorNode, publicKey: 'feedkeyfeedkeyfeedkey', hasPKC: true },
    fieldsFilled: 7, totalFields: 8, lookupOnly: true, keyConflict: true,
  };

  beforeEach(() => {
    csrfFetch.mockReset();
    vi.mocked(api.get).mockResolvedValue({ data: { candidates: [lookupCandidate], target: null } });
  });

  it('warns and makes the public key unselectable', async () => {
    renderModal();
    expect(await screen.findByTestId('copy-nodeinfo-key-conflict')).toBeInTheDocument();
    expect(screen.queryByTestId('copy-nodeinfo-key-blocked')).not.toBeInTheDocument();
    const key = screen.getByRole('checkbox', { name: 'Public Key' });
    expect(key).toBeDisabled();
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Hardware Model' })).toBeChecked());
    expect(key).not.toBeChecked();
  });

  it('shows no conflict warning when the feeds agree', async () => {
    vi.mocked(api.get).mockResolvedValue({
      data: { candidates: [{ ...lookupCandidate, keyConflict: false }], target: null },
    });
    renderModal();
    const key = await screen.findByRole('checkbox', { name: 'Public Key' });
    expect(key).not.toBeDisabled();
    expect(screen.queryByTestId('copy-nodeinfo-key-conflict')).not.toBeInTheDocument();
  });

  it('names the conflict in the result message', async () => {
    csrfFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          copiedFields: ['hwModel'], pushedToDevice: false,
          skippedFields: [{ field: 'publicKey', reason: 'LOOKUP_ONLY_KEY_CONFLICT' }],
        },
      }),
    });
    renderModal();
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Hardware Model' })).toBeChecked());
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText(/nodes\.copy_nodeinfo_key_conflict_skipped/)).toBeInTheDocument();
  });
});

// #6365: Push to NodeDB no longer sends inline; the server queues the request
// in its 30 s enrichment chain and answers `pushQueued`.
describe('CopyNodeInfoModal — Push to NodeDB result', () => {
  beforeEach(() => {
    csrfFetch.mockReset();
    vi.mocked(api.get).mockResolvedValue({
      data: {
        candidates: [{
          sourceId: 'donor-src', sourceName: 'Donor', sourceType: 'meshtastic_tcp',
          node: donorNode, fieldsFilled: 5, totalFields: 8,
        }],
        target: null,
      },
    });
  });

  async function confirmWith(data: Record<string, unknown>) {
    csrfFetch.mockResolvedValue({ ok: true, json: async () => ({ success: true, data }) });
    renderModal();
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Long Name' })).toBeChecked());
    await userEvent.click(screen.getByRole('checkbox', { name: 'nodes.copy_nodeinfo_push_to_device' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    return JSON.parse(String(csrfFetch.mock.calls[0][1].body));
  }

  it('says the request was queued, never that it was sent', async () => {
    const body = await confirmWith({ copiedFields: ['longName'], pushedToDevice: false, pushQueued: true });
    expect(body.pushToNodeDb).toBe(true);
    expect(await screen.findByText(/nodes\.copy_nodeinfo_push_queued/)).toBeInTheDocument();
    expect(screen.queryByText(/nodes\.copy_nodeinfo_pushed/)).toBeNull();
  });

  it('says so when the request could not be scheduled', async () => {
    await confirmWith({ copiedFields: ['longName'], pushedToDevice: false, pushQueued: false, pushError: 'PUSH_SCHEDULING_FAILED' });
    expect(await screen.findByText(/nodes\.copy_nodeinfo_push_failed/)).toBeInTheDocument();
  });
});
