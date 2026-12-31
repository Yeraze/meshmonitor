import { describe, it, expect } from 'vitest';
import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { csrfTokenMiddleware } from './csrf.js';
import { isStaticFileRequest, skipStaticFiles } from './skipStaticFiles.js';

describe.each([['at the root', ''], ['with BASE_URL', '/meshmonitor']])('skipStaticFiles %s (#7010)', (_label, base) => {
  const app = express();
  app.use(skipStaticFiles(session({ secret: 't', resave: false, saveUninitialized: false, rolling: true }), base));
  app.use(skipStaticFiles(csrfTokenMiddleware, base));
  app.use((req, res) => { res.json({ session: !!req.session }); });

  it.each(['/assets/main-abc123.js', '/favicon.ico', '/sw.js', '/locales/en.json', '/manifest.webmanifest'])(
    'sets no cookie for %s',
    async file => {
      const res = await request(app).get(`${base}${file}`);
      expect(res.body.session).toBe(false);
      expect(res.headers['set-cookie']).toBeUndefined();
    },
  );

  // The page itself must set the cookie, so its parallel API calls share one session.
  it.each(['/', '/nodes', '/api/csrf-token', '/api/scripts/run.py', '/API/scripts/run.py'])(
    'keeps the session for %s',
    async url => {
      const res = await request(app).get(`${base}${url}`);
      expect(res.body.session).toBe(true);
      expect(res.headers['set-cookie']).toHaveLength(1);
    },
  );

  it('keeps the session for writes', () => {
    expect(isStaticFileRequest({ method: 'POST', path: `${base}/x.js` }, base)).toBe(false);
  });
});
