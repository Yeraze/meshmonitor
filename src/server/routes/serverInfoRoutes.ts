import { Router, Request, Response } from 'express';
import { getEnvironmentConfig } from '../config/environment.js';
import { serverTimeZone } from '../utils/nodeTimezone.js';
import { getScheduleTimezone } from '../utils/scheduleTimezone.js';

const router: Router = Router();

const env = getEnvironmentConfig();

// Server info endpoint (returns timezone and other server configuration)
router.get('/server-info', async (_req: Request, res: Response) => {
  const chosen = await getScheduleTimezone();
  res.json({
    timezone: env.timezone,
    timezoneProvided: env.timezoneProvided,
    // #7019: the zone schedules and {TIME}/{DATE} use, and the server zone a blank setting means.
    scheduleTimezone: chosen ?? serverTimeZone(),
    scheduleTimezoneSource: chosen ? 'setting' : 'server',
    serverTimezone: serverTimeZone(),
  });
});

export default router;
