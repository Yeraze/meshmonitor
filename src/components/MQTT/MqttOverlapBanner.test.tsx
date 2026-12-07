/**
 * @vitest-environment jsdom
 *
 * Advisory MQTT overlap banner (#5794 Phase 3). The test i18n mock returns
 * keys, so these tests check structure; mqttOverlapText.test.ts checks text.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react';
import { MqttOverlapBanner } from './MqttOverlapBanner';
import type { MqttOverlapWarning } from '../../utils/mqttOverlap';

const { setDismissed } = vi.hoisted(() => ({ setDismissed: vi.fn() }));
vi.mock('../../hooks/useMqttOverlapWarnings', () => ({ setMqttOverlapDismissed: setDismissed }));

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

describe('MqttOverlapBanner dismissals (#6753)', () => {
  const SHARED_KEY = 'shared_broker|a,b|msh/US/#';

  beforeEach(() => {
    setDismissed.mockReset();
    setDismissed.mockResolvedValue(undefined);
  });

  it('offers no dismiss button without sources:write', () => {
    render(<MqttOverlapBanner warnings={[shared]} />);
    expect(screen.queryByRole('button', { name: 'mqtt_overlap.dismiss' })).toBeNull();
  });

  it('never offers to dismiss a "could not check" warning', () => {
    render(<MqttOverlapBanner warnings={[shared, unverified]} canDismiss />);
    expect(screen.getAllByRole('button', { name: 'mqtt_overlap.dismiss' })).toHaveLength(1);
  });

  it('dismisses by key, hides the item, and can show and restore it', async () => {
    render(<MqttOverlapBanner warnings={[shared, unverified]} canDismiss />);
    fireEvent.click(screen.getByRole('button', { name: 'mqtt_overlap.dismiss' }));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
    expect(setDismissed).toHaveBeenCalledWith(expect.anything(), SHARED_KEY, true);

    fireEvent.click(screen.getByRole('button', { name: 'mqtt_overlap.show_dismissed' }));
    fireEvent.click(screen.getByRole('button', { name: 'mqtt_overlap.restore' }));
    await waitFor(() => expect(setDismissed).toHaveBeenLastCalledWith(expect.anything(), SHARED_KEY, false));
    expect(screen.getByRole('button', { name: 'mqtt_overlap.dismiss' })).toBeInTheDocument();
  });

  it('starts with server-dismissed warnings folded away', () => {
    render(<MqttOverlapBanner warnings={[{ ...shared, dismissed: true }, unverified]} canDismiss />);
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['mqtt_overlap.node_unverified_not_loaded']);
    expect(screen.getByText(/mqtt_overlap\.dismissed_count/)).toBeInTheDocument();
  });

  it('keeps the item and says so when the save fails', async () => {
    setDismissed.mockRejectedValueOnce(new Error('403'));
    render(<MqttOverlapBanner warnings={[shared]} canDismiss />);
    fireEvent.click(screen.getByRole('button', { name: 'mqtt_overlap.dismiss' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('mqtt_overlap.dismiss_failed');
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });
});
