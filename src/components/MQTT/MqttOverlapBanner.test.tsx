/**
 * @vitest-environment jsdom
 *
 * Advisory MQTT overlap banner (#5794 Phase 3). The test i18n mock returns
 * keys, so these tests check structure; mqttOverlapText.test.ts checks text.
 */
import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MqttOverlapBanner } from './MqttOverlapBanner';
import type { MqttOverlapWarning } from '../../utils/mqttOverlap';

const shared: MqttOverlapWarning = {
  kind: 'shared_broker',
  severity: 'warning',
  sources: [{ id: 'a', name: 'Bridge A' }, { id: 'b', name: 'Bridge B' }],
  topic: 'msh/US/#',
};
const unverified: MqttOverlapWarning = {
  kind: 'node_unverified',
  severity: 'info',
  sources: [{ id: 'n', name: 'Node N' }],
  reason: 'not_loaded',
};

describe('MqttOverlapBanner', () => {
  it('renders nothing without warnings', () => {
    const { container } = render(<MqttOverlapBanner warnings={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('lists one item per warning, as a status (not an alert that blocks)', () => {
    render(<MqttOverlapBanner warnings={[shared, unverified]} />);
    const banner = screen.getByTestId('mqtt-overlap-banner');
    expect(banner).toHaveAttribute('role', 'status');
    const items = within(banner).getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual([
      'mqtt_overlap.shared_broker',
      'mqtt_overlap.node_unverified_not_loaded',
    ]);
    expect(within(banner).getByText('mqtt_overlap.title')).toBeInTheDocument();
    expect(within(banner).getByText(/mqtt_overlap\.advisory/)).toBeInTheDocument();
  });

  it('uses the warning style when any item is a warning', () => {
    render(<MqttOverlapBanner warnings={[shared, unverified]} />);
    expect(screen.getByTestId('mqtt-overlap-banner').className).not.toMatch(/info/);
  });

  it('uses the quieter info style when every item is info', () => {
    render(<MqttOverlapBanner warnings={[unverified]} />);
    expect(screen.getByTestId('mqtt-overlap-banner').className).toMatch(/info/);
  });

  it('takes a custom title and links to the docs section', () => {
    render(<MqttOverlapBanner warnings={[shared]} title="Saved, but:" />);
    expect(screen.getByText('Saved, but:')).toBeInTheDocument();
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', expect.stringContaining('/features/mqtt-setups#overlap-warnings'));
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
  });
});
