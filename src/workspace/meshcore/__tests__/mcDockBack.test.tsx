/**
 * @vitest-environment jsdom
 *
 * A MeshCore settings page's dock hides once its edits are saved or
 * discarded, taking its leave guard with it. The guard's placeholder history
 * entry must go with it, so Back still leaves the page in one press.
 */
import { describe, it, expect, vi } from 'vitest';
import { configure, fireEvent, screen, waitFor } from '@testing-library/react';
import { meshcoreFixtures } from '../../__fixtures__/meshcore';
import { goBack, goTo, realUrl, renderSettings } from '../../settings/__tests__/renderSettings';
import { HELTEC } from './renderMeshCore';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./mocks')).wsMock(orig));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

configure({ asyncUtilTimeout: 8000 });

describe('MeshCore settings dock and Back', () => {
  it('after Discard clears the edits, one Back leaves the page', async () => {
    renderSettings(HELTEC, { fixtures: meshcoreFixtures({ writes: [] }) });
    await screen.findByRole('complementary', { name: 'Heltec MeshCore' });
    goTo(`${HELTEC}/settings/radio`);
    await screen.findByText('Multi-ACKs');
    fireEvent.change(screen.getByLabelText('Bandwidth (kHz)'), { target: { value: '250' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull());
    goBack();
    await waitFor(() => expect(realUrl()).toBe(HELTEC));
  });
});
