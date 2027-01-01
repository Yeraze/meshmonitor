import React, { useContext } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useScheduleTimezone } from '../hooks/useScheduleTimezone';

/** Says which time zone a cron field runs in (#7019). Draws nothing until it is known. */
const ScheduleTimezoneHint: React.FC<{ className?: string }> = ({ className = 'setting-description' }) => {
  // Cron fields also render in trees with no query client; the hint is optional there.
  const client = useContext(QueryClientContext);
  return client ? <Hint className={className} /> : null;
};

const Hint: React.FC<{ className: string }> = ({ className }) => {
  const { t } = useTranslation();
  const zone = useScheduleTimezone();
  if (!zone) return null;
  return (
    <span className={className}>
      {zone.scheduleTimezoneSource === 'setting'
        ? t('automation.schedule_timezone.hint_setting', { zone: zone.scheduleTimezone })
        : t('automation.schedule_timezone.hint_server', { zone: zone.scheduleTimezone })}
    </span>
  );
};

export default ScheduleTimezoneHint;
