/** @vitest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ScheduleTimezoneHint from './ScheduleTimezoneHint';

const getServerInfo = vi.hoisted(() => vi.fn());
vi.mock('../services/api', () => ({ default: { getServerInfo } }));
vi.mock('react-i18next', () => {
  const t = (key: string, o?: { zone?: string }) => `${key}|${o?.zone}`;
  return { useTranslation: () => ({ t }) };
});

const withClient = () => render(
  <QueryClientProvider client={new QueryClient()}><ScheduleTimezoneHint /></QueryClientProvider>,
);

describe('ScheduleTimezoneHint (#7019)', () => {
  beforeEach(() => getServerInfo.mockReset());

  it('names the zone and where it came from', async () => {
    getServerInfo.mockResolvedValue({ scheduleTimezone: 'Europe/London', scheduleTimezoneSource: 'setting', serverTimezone: 'UTC' });
    withClient();
    expect(await screen.findByText('automation.schedule_timezone.hint_setting|Europe/London')).toBeInTheDocument();
  });

  it('says when it is the server zone', async () => {
    getServerInfo.mockResolvedValue({ scheduleTimezone: 'UTC', scheduleTimezoneSource: 'server', serverTimezone: 'UTC' });
    withClient();
    expect(await screen.findByText('automation.schedule_timezone.hint_server|UTC')).toBeInTheDocument();
  });

  it('draws nothing with no query client', () => {
    const { container } = render(<ScheduleTimezoneHint />);
    expect(container).toBeEmptyDOMElement();
    expect(getServerInfo).not.toHaveBeenCalled();
  });
});
