import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

vi.mock('../config/environment.js', () => ({
  getEnvironmentConfig: vi.fn().mockReturnValue({
    timezone: 'America/New_York',
    timezoneProvided: true,
  }),
}));

const getScheduleTimezone = vi.hoisted(() => vi.fn());
vi.mock('../utils/scheduleTimezone.js', () => ({ getScheduleTimezone }));
vi.mock('../utils/nodeTimezone.js', () => ({ serverTimeZone: () => 'America/New_York' }));

import serverInfoRoutes from './serverInfoRoutes.js';

const app = express();
app.use('/', serverInfoRoutes);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GET /server-info', () => {
  it('returns timezone configuration', async () => {
    const res = await request(app).get('/server-info');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      timezone: 'America/New_York',
      timezoneProvided: true,
      scheduleTimezone: 'America/New_York',
      scheduleTimezoneSource: 'server',
      serverTimezone: 'America/New_York',
    });
  });

  it('reports the chosen schedule time zone beside the server one (#7019)', async () => {
    getScheduleTimezone.mockResolvedValue('Europe/London');
    const res = await request(app).get('/server-info');
    expect(res.body).toMatchObject({
      scheduleTimezone: 'Europe/London',
      scheduleTimezoneSource: 'setting',
      serverTimezone: 'America/New_York',
    });
  });
});
