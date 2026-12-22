const ALLOWED_MEDIA_SUFFIXES = [
  '.cdninstagram.com',
  '.fbcdn.net',
];

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

/**
 * Validates that a media URL points strictly to an HTTPS Meta/Instagram CDN host
 * to prevent open-proxy SSRF abuse.
 */
export function isAllowedMediaHost(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || '').trim());
  } catch {
    return false;
  }

  if (u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;
  if (u.port && u.port !== '443') return false;

  const host = u.hostname.toLowerCase();
  // Reject IP literals or bare hostnames
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) return false;

  return ALLOWED_MEDIA_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/**
 * Sanitizes a filename for Content-Disposition headers.
 */
export function sanitizeFilename(rawName, fallback = 'threads-video.mp4') {
  const base = String(rawName || '').split(/[\\/]/).pop() || '';
  const cleaned = base
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^[._]+|[._]+$/g, '');
  if (!cleaned) return fallback;
  return cleaned.endsWith('.mp4') ? cleaned : `${cleaned}.mp4`;
}

/**
 * Lightweight per-isolate sliding-window rate limiter.
 * For global strict enforcement across all Cloudflare PoPs, pair with Cloudflare WAF Rate Limiting Rules.
 */
const buckets = new Map();
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 10;

export function checkRateLimit(clientIp) {
  const now = Date.now();
  const key = String(clientIp || 'unknown');
  const timestamps = (buckets.get(key) || []).filter((ts) => now - ts < WINDOW_MS);

  if (timestamps.length >= MAX_REQUESTS) {
    const retryAfterSec = Math.max(1, Math.ceil((WINDOW_MS - (now - timestamps[0])) / 1000));
    return { allowed: false, retryAfterSec };
  }

  timestamps.push(now);
  buckets.set(key, timestamps);

  // Prevent unbounded memory growth inside a long-lived isolate
  if (buckets.size > 1000) {
    for (const [ip, list] of buckets.entries()) {
      const fresh = list.filter((ts) => now - ts < WINDOW_MS);
      if (fresh.length === 0) buckets.delete(ip);
      else buckets.set(ip, fresh);
    }
  }

  return { allowed: true, retryAfterSec: 0 };
}

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}
