import express from 'express';
import { optionalAuth } from '../auth/authMiddleware.js';
import { logger } from '../../utils/logger.js';
import { safeFetch, SsrfBlockedError } from '../utils/ssrfGuard.js';
import databaseService from '../../services/database.js';

const router = express.Router();

/**
 * Whether link previews are enabled for this instance (issue #3416).
 *
 * Defense in depth: an operator can hard-disable via the `LINK_PREVIEWS_ENABLED`
 * env var (set to `false`/`0`), which wins regardless of the UI. Otherwise the
 * global `linkPreviewsEnabled` database setting controls it. Default is enabled
 * (absent setting => previews on) to preserve the previous behavior. Either
 * source being off means no external URL is ever fetched.
 */
async function linkPreviewsEnabled(): Promise<boolean> {
  const env = process.env.LINK_PREVIEWS_ENABLED?.trim().toLowerCase();
  if (env === 'false' || env === '0') {
    return false;
  }
  const setting = await databaseService.settings.getSetting('linkPreviewsEnabled');
  return !(setting === '0' || setting === 'false');
}

interface LinkMetadata {
  url: string;
  title?: string;
  description?: string;
  image?: string;
  siteName?: string;
}

// --- In-memory link preview cache ---
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const CACHE_MAX_SIZE = 500;

interface CacheEntry {
  metadata: LinkMetadata;
  fetchedAt: number;
}

const previewCache = new Map<string, CacheEntry>();

function getCachedPreview(url: string): LinkMetadata | null {
  const entry = previewCache.get(url);
  if (!entry) return null;

  if (Date.now() - entry.fetchedAt > CACHE_TTL_MS) {
    previewCache.delete(url);
    return null;
  }

  // Move to end for LRU ordering (Map preserves insertion order)
  previewCache.delete(url);
  previewCache.set(url, entry);

  return entry.metadata;
}

function setCachedPreview(url: string, metadata: LinkMetadata): void {
  // Evict oldest entries if at capacity
  if (previewCache.size >= CACHE_MAX_SIZE) {
    const oldestKey = previewCache.keys().next().value;
    if (oldestKey) {
      previewCache.delete(oldestKey);
    }
  }

  previewCache.set(url, { metadata, fetchedAt: Date.now() });
}

const LINK_PREVIEW_MAX_BYTES = 512 * 1024;

/**
 * Read at most `maxBytes` of a response body as UTF-8, then cancel the rest,
 * so a huge page costs no more than its first `maxBytes` (#6646 N19).
 */
export async function readTextPrefix(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return (await response.text()).slice(0, maxBytes);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const room = maxBytes - total;
      const chunk = value.byteLength > room ? value.subarray(0, room) : value;
      chunks.push(chunk);
      total += chunk.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks).toString('utf-8');
}

/**
 * Fetches link preview metadata from a URL
 * Extracts Open Graph and meta tags for preview display
 * Results are cached in-memory for 24 hours
 */
router.get('/link-preview', optionalAuth(), async (req, res) => {
  try {
    // Privacy guard (issue #3416): never make an external request when link
    // previews are disabled, regardless of the URL or cache state.
    if (!(await linkPreviewsEnabled())) {
      logger.debug('📎 Link previews are disabled; refusing to fetch');
      return res.status(403).json({ error: 'Link previews are disabled' });
    }

    const { url } = req.query;

    if (!url || typeof url !== 'string') {
      return res.status(400).json({ error: 'URL parameter is required' });
    }

    // Validate URL format
    let validatedUrl: URL;
    try {
      validatedUrl = new URL(url);

      // Only allow http and https protocols
      if (!['http:', 'https:'].includes(validatedUrl.protocol)) {
        return res.status(400).json({ error: 'Only HTTP and HTTPS URLs are supported' });
      }
    } catch (error) {
      return res.status(400).json({ error: 'Invalid URL format' });
    }

    // Check cache first
    const cached = getCachedPreview(url);
    if (cached) {
      logger.debug(`📎 Link preview cache hit for: ${url}`);
      res.set('Cache-Control', 'public, max-age=3600');
      res.set('X-Cache', 'HIT');
      return res.json(cached);
    }

    logger.debug(`📎 Fetching link preview for: ${url}`);

    // Fetch the URL with a timeout
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000); // 5 second timeout

    try {
      const response = await safeFetch(
        url,
        {
          signal: controller.signal,
          headers: {
            'User-Agent': 'MeshMonitor-LinkPreview/1.0',
          },
        },
        // Public URLs only: blocks RFC1918, loopback, metadata, etc. on every
        // redirect hop too (#6645).
        { strict: true }
      );

      clearTimeout(timeoutId);

      if (!response.ok) {
        logger.warn(`Failed to fetch URL: ${response.status} ${response.statusText}`);
        return res.status(response.status).json({ error: 'Failed to fetch URL' });
      }

      // Check content type - only process HTML
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('text/html')) {
        logger.debug(`URL is not HTML (${contentType}), returning basic metadata`);
        const metadata: LinkMetadata = {
          url,
          title: validatedUrl.hostname,
          siteName: validatedUrl.hostname
        };
        setCachedPreview(url, metadata);
        res.set('Cache-Control', 'public, max-age=3600');
        res.set('X-Cache', 'MISS');
        return res.json(metadata);
      }

      // The tags we want live in <head>: read at most the first 512 KiB.
      const html = await readTextPrefix(response, LINK_PREVIEW_MAX_BYTES);

      // Parse metadata from HTML
      const metadata = extractMetadata(html, url);

      // Cache the result
      setCachedPreview(url, metadata);

      logger.debug(`✅ Link preview extracted: ${metadata.title || 'No title'}`);
      res.set('Cache-Control', 'public, max-age=3600');
      res.set('X-Cache', 'MISS');
      res.json(metadata);

    } catch (fetchError: any) {
      clearTimeout(timeoutId);

      if (fetchError instanceof SsrfBlockedError) {
        logger.warn(`Link preview blocked by SSRF guard (${fetchError.reason}): ${url}`);
        return res.status(400).json({ error: 'URL target not allowed' });
      }

      if (fetchError.name === 'AbortError') {
        logger.warn(`Link preview fetch timeout for: ${url}`);
        return res.status(504).json({ error: 'Request timeout' });
      }

      logger.error('Error fetching link preview:', fetchError);
      return res.status(500).json({ error: 'Failed to fetch link preview' });
    }

  } catch (error) {
    logger.error('Error in link preview endpoint:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * Extracts metadata from HTML content
 * Looks for Open Graph tags, Twitter Card tags, and standard meta tags
 */
function extractMetadata(html: string, url: string): LinkMetadata {
  const metadata: LinkMetadata = { url };

  // Extract Open Graph tags
  const ogTitle = html.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i);
  const ogDescription = html.match(/<meta[^>]*property=["']og:description["'][^>]*content=["']([^"']+)["']/i);
  const ogImage = html.match(/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i);
  const ogSiteName = html.match(/<meta[^>]*property=["']og:site_name["'][^>]*content=["']([^"']+)["']/i);

  // Extract Twitter Card tags as fallback
  const twitterTitle = html.match(/<meta[^>]*name=["']twitter:title["'][^>]*content=["']([^"']+)["']/i);
  const twitterDescription = html.match(/<meta[^>]*name=["']twitter:description["'][^>]*content=["']([^"']+)["']/i);
  const twitterImage = html.match(/<meta[^>]*name=["']twitter:image["'][^>]*content=["']([^"']+)["']/i);

  // Extract standard meta tags as fallback
  const metaDescription = html.match(/<meta[^>]*name=["']description["'][^>]*content=["']([^"']+)["']/i);
  const titleTag = html.match(/<title[^>]*>([^<]+)<\/title>/i);

  // Populate metadata with preference: OG > Twitter > Standard
  metadata.title = ogTitle?.[1] || twitterTitle?.[1] || titleTag?.[1];
  metadata.description = ogDescription?.[1] || twitterDescription?.[1] || metaDescription?.[1];
  metadata.image = ogImage?.[1] || twitterImage?.[1];
  metadata.siteName = ogSiteName?.[1];

  // Clean up HTML entities in text fields
  if (metadata.title) {
    metadata.title = decodeHtmlEntities(metadata.title);
  }
  if (metadata.description) {
    metadata.description = decodeHtmlEntities(metadata.description);
  }
  if (metadata.siteName) {
    metadata.siteName = decodeHtmlEntities(metadata.siteName);
  }

  // Make image URL absolute if it's relative
  if (metadata.image && !metadata.image.startsWith('http')) {
    try {
      const baseUrl = new URL(url);
      metadata.image = new URL(metadata.image, baseUrl.origin).toString();
    } catch (error) {
      logger.warn('Failed to resolve relative image URL:', error);
      delete metadata.image;
    }
  }

  return metadata;
}

/**
 * Decodes HTML entities in text
 */
function decodeHtmlEntities(text: string): string {
  const entities: Record<string, string> = {
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
    '&apos;': "'",
  };

  return text.replace(/&[a-z0-9#]+;/gi, (match) => entities[match] || match);
}

export default router;
