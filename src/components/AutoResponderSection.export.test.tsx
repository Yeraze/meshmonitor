/**
 * @vitest-environment jsdom
 *
 * Auto Responder "Export all" (#6365): with nothing selected the export posts
 * every script's path string, not the script metadata objects. The server
 * export route takes `{ scripts: string[] }`.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AutoResponderSection from './AutoResponderSection';
import type { Channel } from '../types/device';

const { csrfFetchMock } = vi.hoisted(() => ({ csrfFetchMock: vi.fn() }));
vi.mock('../hooks/useCsrfFetch', () => ({ useCsrfFetch: () => csrfFetchMock }));
vi.mock('./ToastContainer', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../hooks/useSourceQuery', () => ({ useSourceQuery: () => '' }));
vi.mock('../hooks/useSaveBar', () => ({ useSaveBar: () => {} }));
vi.mock('../services/api', () => ({
  default: {
    get: vi.fn().mockResolvedValue({
      scripts: [
        { path: '/data/scripts/weather.py', filename: 'weather.py', language: 'Python' },
        { path: '/data/scripts/ping.sh', filename: 'ping.sh', language: 'Shell' },
      ],
    }),
  },
}));
vi.mock('./ScriptTestModal', () => ({ default: () => null }));
vi.mock('./auto-responder/ScriptDependenciesPanel', () => ({ default: () => null }));

const channels: Channel[] = [
  { id: 0, name: 'Primary', psk: 'test', uplinkEnabled: true, downlinkEnabled: true, createdAt: 0, updatedAt: 0 },
];

describe('AutoResponderSection script export', () => {
  beforeEach(() => {
    csrfFetchMock.mockReset().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({}),
      blob: async () => new Blob(['zip']),
    });
    // jsdom has no object URLs.
    (window.URL as unknown as { createObjectURL: () => string }).createObjectURL = () => 'blob:x';
    (window.URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => {};
  });

  it('posts path strings when exporting all scripts', async () => {
    const user = userEvent.setup();
    render(
      <AutoResponderSection
        enabled
        triggers={[]}
        channels={channels}
        skipIncompleteNodes={false}
        baseUrl=""
        onEnabledChange={() => {}}
        onTriggersChange={() => {}}
        onSkipIncompleteNodesChange={() => {}}
      />,
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    await user.click(screen.getByRole('button', { name: /auto_responder\.script_management/ }));
    const exportButton = screen.getByRole('button', { name: /auto_responder\.export_scripts/ });
    await waitFor(() => expect(exportButton).not.toBeDisabled());
    await user.click(exportButton);
    await user.click(screen.getByRole('button', { name: /auto_responder\.download_zip/ }));

    await waitFor(() => {
      const call = csrfFetchMock.mock.calls.find(([url]) => String(url).endsWith('/api/scripts/export'));
      expect(call).toBeDefined();
      const body = JSON.parse((call![1] as RequestInit).body as string);
      expect(body.scripts).toEqual(['/data/scripts/weather.py', '/data/scripts/ping.sh']);
    });
  });
});
