import { extractThreadsVideos, validateThreadsUrl } from './extractor.js';
import {
  SECURITY_HEADERS,
  checkRateLimit,
  isAllowedMediaHost,
  jsonResponse,
  sanitizeFilename,
} from './security.js';

const DEFAULT_MAX_BYTES = 200 * 1024 * 1024; // 200 MB
const STREAM_TIMEOUT_MS = 60_000;

async function handleExtract(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  try {
    validateThreadsUrl(body?.url);
  } catch (err) {
    return jsonResponse({ error: err.message }, 400);
  }

  const result = await extractThreadsVideos(body.url);
  if (result.videos.length === 0) {
    const hasFallback = Boolean(env?.EXTRACTOR_API_URL);
    return jsonResponse(
      {
        error: hasFallback
          ? 'Video tidak ditemukan lewat ekstraksi langsung. Mencoba jalur fallback tidak mengembalikan metadata; coba klik Unduh Langsung.'
          : 'Video tidak ditemukan pada postingan tersebut. Pastikan postingan bersifat publik, berisi video, dan tidak dibatasi login oleh Threads.',
        postId: result.postId,
        hasFallback,
      },
      422
    );
  }

  return jsonResponse({
    ok: true,
    postId: result.postId,
    author: result.author,
    caption: result.caption,
    thumbnail: result.thumbnail,
    strategy: result.strategy,
    videos: result.videos,
  });
}

async function streamVideoUrl(mediaUrl, filename, maxBytes) {
  if (!isAllowedMediaHost(mediaUrl)) {
    return jsonResponse({ error: 'Domain media tidak diizinkan.' }, 400);
  }

  const upstream = await fetch(mediaUrl, {
    method: 'GET',
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: '*/*',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(STREAM_TIMEOUT_MS),
  });

  if (!upstream.ok || !upstream.body) {
    return jsonResponse(
      { error: 'Gagal mengambil aliran video dari CDN Threads. Tautan mungkin kedaluwarsa.' },
      502
    );
  }

  const contentLength = Number(upstream.headers.get('content-length') || 0);
  if (contentLength > maxBytes) {
    return jsonResponse({ error: 'Ukuran video melebihi batas 200 MB.' }, 413);
  }

  const headers = new Headers(SECURITY_HEADERS);
  headers.set('Content-Type', upstream.headers.get('content-type') || 'video/mp4');
  headers.set('Content-Disposition', `attachment; filename="${sanitizeFilename(filename)}"`);
  headers.set('Cache-Control', 'no-store');
  if (contentLength > 0) {
    headers.set('Content-Length', String(contentLength));
  }

  return new Response(upstream.body, {
    status: 200,
    headers,
  });
}

async function handleDownload(request, env) {
  const maxBytes = Number(env?.MAX_BYTES || DEFAULT_MAX_BYTES);
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  // Mode A: Direct streaming from an already-extracted, verified Meta CDN URL
  if (body?.mediaUrl) {
    const filename = sanitizeFilename(body.filename || 'threads-video.mp4');
    return await streamVideoUrl(body.mediaUrl, filename, maxBytes);
  }

  // Mode B: Extract from Threads post URL and immediately stream the best MP4
  let target;
  try {
    target = validateThreadsUrl(body?.url);
  } catch (err) {
    return jsonResponse({ error: err.message }, 400);
  }

  const result = await extractThreadsVideos(target.canonicalUrl);
  if (result.videos.length > 0) {
    const best = result.videos[0];
    const filename = sanitizeFilename(`threads-${result.postId}.mp4`);
    return await streamVideoUrl(best.url, filename, maxBytes);
  }

  // Optional fallback to user-configured container/yt-dlp backend
  if (env?.EXTRACTOR_API_URL) {
    try {
      const fallbackRes = await fetch(env.EXTRACTOR_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: target.canonicalUrl }),
        signal: AbortSignal.timeout(STREAM_TIMEOUT_MS),
      });
      if (fallbackRes.ok && fallbackRes.body) {
        const headers = new Headers(SECURITY_HEADERS);
        headers.set('Content-Type', fallbackRes.headers.get('content-type') || 'video/mp4');
        headers.set(
          'Content-Disposition',
          fallbackRes.headers.get('content-disposition') ||
            `attachment; filename="${sanitizeFilename(`threads-${target.postId}.mp4`)}"`
        );
        headers.set('Cache-Control', 'no-store');
        return new Response(fallbackRes.body, { status: 200, headers });
      }
    } catch {
      // Fall through to error response below
    }
  }

  return jsonResponse(
    {
      error:
        'Video tidak dapat diekstrak dari postingan Threads ini. Pastikan postingan publik dan berisi video.',
    },
    422
  );
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/health' && request.method === 'GET') {
      return jsonResponse({
        ok: true,
        runtime: 'cloudflare-workers',
        extractor: 'edge-fetch-multi-strategy',
        fallbackConfigured: Boolean(env?.EXTRACTOR_API_URL),
      });
    }

    if (url.pathname.startsWith('/api/')) {
      const clientIp = request.headers.get('CF-Connecting-IP') || 'local';
      const limit = checkRateLimit(clientIp);
      if (!limit.allowed) {
        return jsonResponse(
          { error: `Terlalu banyak permintaan. Coba lagi dalam ${limit.retryAfterSec} detik.` },
          429,
          { 'Retry-After': String(limit.retryAfterSec) }
        );
      }

      if (url.pathname === '/api/extract' && request.method === 'POST') {
        return await handleExtract(request, env);
      }

      if (url.pathname === '/api/download' && request.method === 'POST') {
        return await handleDownload(request, env);
      }

      return jsonResponse({ error: 'Endpoint API tidak ditemukan.' }, 404);
    }

    // Serve static frontend assets from ./public
    if (env?.ASSETS) {
      const assetRes = await env.ASSETS.fetch(request);
      const response = new Response(assetRes.body, assetRes);
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
        response.headers.set(k, v);
      }
      return response;
    }

    return new Response('Not Found', { status: 404, headers: SECURITY_HEADERS });
  },
};
