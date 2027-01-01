import { useQuery } from '@tanstack/react-query';
import apiService from '../services/api';

export interface ScheduleTimezone {
  /** The zone cron schedules and message {DATE}/{TIME} tokens use (#7019). */
  scheduleTimezone: string;
  /** `setting`: chosen in settings. `server`: blank, so the server's own zone. */
  scheduleTimezoneSource: 'setting' | 'server';
  /** What a blank setting means on this server. */
  serverTimezone: string;
}

/** Keyed under `settings`, so a settings save in either layout reads it again. */
export function useScheduleTimezone(): ScheduleTimezone | undefined {
  const { data } = useQuery<ScheduleTimezone>({
    queryKey: ['settings', 'schedule-timezone'],
    queryFn: () => apiService.getServerInfo(),
    staleTime: 5 * 60_000,
    retry: false,
  });
  return data?.scheduleTimezone ? data : undefined;
}
