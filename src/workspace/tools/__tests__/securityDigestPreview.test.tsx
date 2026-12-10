/**
 * @vitest-environment jsdom
 *
 * The security digest card has Classic's Preview: on a press it asks the
 * server to build the digest from saved settings and shows it as it would be
 * sent. Building it sends nothing (only Send now posts to Apprise), and
 * opening the page asks for nothing.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { G2, nonGets, renderTools } from './renderTools';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));

const ROUTE = `${G2}/security`;

describe('security digest preview', () => {
  it('Preview builds the digest on a press, shows it, and Close hides it', async () => {
    renderTools(ROUTE);
    const preview = await screen.findByRole('button', { name: 'Preview' }, { timeout: 10_000 });
    expect(nonGets()).toEqual([]);
    fireEvent.click(preview);
    expect(await screen.findByText('2 nodes share a public key: Glyfada Beach, Kifisia Rooftop.')).toBeInTheDocument();
    expect(nonGets().filter((r) => r.includes('/api/security/digest/preview'))).toHaveLength(1);
    expect(nonGets().some((r) => r.includes('/api/security/digest/send'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /Close preview/ }));
    await waitFor(() => expect(screen.queryByText(/2 nodes share a public key/)).toBeNull());
  });
});
