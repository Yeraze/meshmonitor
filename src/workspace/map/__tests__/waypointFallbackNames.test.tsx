/**
 * @vitest-environment jsdom
 *
 * An unnamed waypoint, and a channel the picker has no name for, are named
 * through en.json (#6365), not hardcoded English.
 */
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWorkspace } from '../../test/renderWorkspace';
import { DeleteWaypointSheet } from '../WaypointSheet';
import type { Waypoint } from '../../../types/waypoint';

describe('waypoint fallback names', () => {
  it('names an unnamed waypoint and an unknown channel from en.json', async () => {
    const waypoint = { waypointId: 7, name: '', channel: 3, isVirtual: false, hopLimit: null } as unknown as Waypoint;
    renderWorkspace(
      <DeleteWaypointSheet waypoint={waypoint} sourceName="Station G2" channels={[]} onClose={vi.fn()} onDelete={vi.fn()} />,
    );
    const sheet = await screen.findByRole('dialog', { name: 'Delete waypoint “Waypoint 7”?' });
    expect(sheet).toHaveTextContent('Sends 1 waypoint delete on Channel 3');
  });
});
