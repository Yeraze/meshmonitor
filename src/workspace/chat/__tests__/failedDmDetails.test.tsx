/**
 * @vitest-environment jsdom
 *
 * A failed DM's details say what its row says: the badge reads "Failed" (the row's
 * word, not Classic's "Not Confirmed"), and the help text does not mention the red X
 * that only Classic draws.
 */
import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWorkspace } from '../../test/renderWorkspace';
import MessageDetailsPanel from '../MessageDetailsPanel';
import type { MeshMessage } from '../../../types/message';

const failed = {
  id: 'src-g2_1_42',
  from: '!a1b2c300',
  to: '!a1b2c301',
  fromNodeId: '!a1b2c300',
  toNodeId: '!a1b2c301',
  channel: -1,
  text: 'Are you there?',
  timestamp: new Date(),
  portnum: 1,
  ackFailed: true,
} as MeshMessage;

describe('failed DM details', () => {
  it('the badge says Failed and the help text has no red X', async () => {
    renderWorkspace(
      <MessageDetailsPanel
        message={failed}
        direction="sent"
        sourceId="src-g2"
        nodes={[]}
        phone={false}
        timeFormat="24"
        dateFormat="DD/MM/YYYY"
        onNodeClick={() => {}}
        onClose={() => {}}
      />,
    );
    const panel = await screen.findByRole('complementary');
    expect(panel).toHaveTextContent('Failed');
    expect(panel).not.toHaveTextContent('Not Confirmed');
    expect(panel).not.toHaveTextContent(/red X/i);
  });
});
