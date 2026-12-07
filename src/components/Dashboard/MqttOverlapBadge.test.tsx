/**
 * @vitest-environment jsdom
 *
 * Source-card MQTT overlap badge (#6753): opens the warnings on click, and is
 * gone once every warning on the source is dismissed.
 */
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import MqttOverlapBadge from './MqttOverlapBadge';
import type { MqttOverlapWarning } from '../../utils/mqttOverlap';

vi.mock('../../hooks/useMqttOverlapWarnings', () => ({ setMqttOverlapDismissed: vi.fn() }));

const shared: MqttOverlapWarning = {
  kind: 'shared_broker',
  severity: 'warning',
  sources: [{ id: 'a', name: 'Bridge A' }, { id: 'b', name: 'Bridge B' }],
  topic: 'msh/US/#',
};

describe('MqttOverlapBadge', () => {
  it('opens the warnings without passing the click to the card', () => {
    const onCard = vi.fn();
    render(
      <div onClick={onCard}>
        <MqttOverlapBadge sourceId="a" warnings={[shared]} canDismiss />
      </div>,
    );
    fireEvent.click(screen.getByTestId('mqtt-overlap-a'));
    expect(screen.getByTestId('mqtt-overlap-banner')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /dismiss$/i })).toBeInTheDocument();
    expect(onCard).not.toHaveBeenCalled();
  });

  it('is hidden when every warning is dismissed and the viewer cannot restore', () => {
    const { container } = render(
      <MqttOverlapBadge sourceId="a" warnings={[{ ...shared, dismissed: true }]} canDismiss={false} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('shrinks to an "N dismissed" link that opens straight to Restore', () => {
    render(<MqttOverlapBadge sourceId="a" warnings={[{ ...shared, dismissed: true }]} canDismiss />);
    const link = screen.getByTestId('mqtt-overlap-a');
    expect(link).toHaveAttribute('data-severity', 'dismissed');
    expect(link.textContent).toMatch(/dismissed_badge|1 dismissed/);
    fireEvent.click(link);
    expect(screen.getByRole('button', { name: /restore$/i })).toBeInTheDocument();
  });

  it('stays a warning badge while any warning on the source is not dismissed', () => {
    const loop: MqttOverlapWarning = { kind: 'bridge_loop', severity: 'warning', sources: [{ id: 'a', name: 'Bridge A' }] };
    render(<MqttOverlapBadge sourceId="a" warnings={[{ ...shared, dismissed: true }, loop]} canDismiss />);
    expect(screen.getByTestId('mqtt-overlap-a')).toHaveAttribute('data-severity', 'warning');
  });
});
