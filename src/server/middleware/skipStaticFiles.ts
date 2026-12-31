/**
 * Keep session handling away from static files (#7010).
 *
 * The CSRF middleware writes a token into every new session, so any request
 * that reaches it is answered with a session cookie. For a static file that
 * cookie has no use, and when the response arrives late it replaces a newer
 * session. The service worker fetches hundreds of these files in the
 * background on a first visit.
 *
 * The HTML pages still get a session: the first page load sets the one cookie
 * that the API calls it then makes in parallel all share. Without it, each of
 * those calls would start a session with a CSRF token of its own.
 */
import type { Request, RequestHandler } from 'express';

/** A GET/HEAD for a path with a file extension, outside the API. */
export function isStaticFileRequest(req: Pick<Request, 'method' | 'path'>, baseUrl: string): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  // Express matches mount paths case-insensitively, so compare the same way.
  const path = req.path.toLowerCase();
  const isApi = ['/api', `${baseUrl.toLowerCase()}/api`].some(api => path === api || path.startsWith(`${api}/`));
  return !isApi && /\.[a-z0-9]+$/.test(path);
}

/** Run `middleware` for everything except static files. */
export function skipStaticFiles(middleware: RequestHandler, baseUrl: string): RequestHandler {
  return (req, res, next) => (isStaticFileRequest(req, baseUrl) ? next() : middleware(req, res, next));
}
