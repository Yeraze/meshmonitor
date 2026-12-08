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
  default: { get: vi.fn(), post: vi.fn() },
}));

vi.mock('../../hooks/useCsrfFetch', () => ({
  useCsrfFetch: () => vi.fn(),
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
