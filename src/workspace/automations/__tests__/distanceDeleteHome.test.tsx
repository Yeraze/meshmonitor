/**
 * @vitest-environment jsdom
 *
 * Auto Delete by Distance (#6365): clearing the home point reaches the server
 * as empty values (it used to be left out, so the old home stayed and the
 * purge kept measuring from it), and the save dock says a save does not bring
 * a purge forward.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { AUTO, renderAutomations, writes } from './renderAutomations';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

describe('Auto Delete by Distance home point', () => {
  it('a cleared home is saved as empty lat and lon', async () => {
    const { log } = renderAutomations(`${AUTO}/auto-delete-by-distance`);
    for (const label of ['Latitude', 'Longitude']) {
      const input = await screen.findByLabelText(label);
      fireEvent.change(input, { target: { value: '' } });
      fireEvent.blur(input);
    }
    expect(await screen.findByText('Saving purges nothing now; the next purge is one interval after the last one (or one interval after this save if none has run or one is overdue). Sends nothing on the mesh')).toBeInTheDocument();
    const save = await screen.findByRole('button', { name: 'Save' });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() => expect(writes(log, '/api/settings')).toHaveLength(1));
    expect(writes(log, '/api/settings')[0].body).toMatchObject({ autoDeleteByDistanceLat: '', autoDeleteByDistanceLon: '' });
  });

  it('the interval says a save waits one interval before the first run', async () => {
    renderAutomations(`${AUTO}/auto-delete-by-distance`);
    expect(await screen.findByText('Saving does not start a run. The next run is one interval after the last one, or one interval after you save if none ran in the last interval.')).toBeInTheDocument();
  });
});
