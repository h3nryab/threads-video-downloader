import { isAllowedMediaHost } from './security.js';

const FETCH_TIMEOUT_MS = 15_000;

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Upgrade-Insecure-Requests': '1',
};

/**
 * Validates and normalizes a public Threads post URL.
 */
export function validateThreadsUrl(raw) {
  let u;
  try {
    u = new URL(String(raw || '').trim());
  } catch {
    throw new Error('Masukkan tautan Threads yang valid.');
  }

  if (u.protocol !== 'https:') {
    throw new Error('Tautan harus menggunakan HTTPS.');
  }

  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  if (!['threads.net', 'threads.com'].includes(host)) {
    throw new Error('Hanya tautan threads.net atau threads.com yang diterima.');
  }

  const userPostMatch = u.pathname.match(/^\/@([^/]+)\/post\/([A-Za-z0-9_-]+)\/?$/);
  const shortPostMatch = u.pathname.match(/^\/(?:t|post)\/([A-Za-z0-9_-]+)\/?$/);

  if (!userPostMatch && !shortPostMatch) {
    throw new Error(
      'Format tautan postingan tidak dikenali. Salin tautan langsung dari postingan Threads.'
    );
  }

  const author = userPostMatch ? userPostMatch[1] : null;
  const postId = userPostMatch ? userPostMatch[2] : shortPostMatch[1];
  const canonicalPath = author ? `/@${author}/post/${postId}` : `/t/${postId}`;

  return {
    postId,
    author,
    canonicalUrl: `https://www.threads.com${canonicalPath}`,
    altCanonicalUrl: `https://www.threads.net${canonicalPath}`,
    embedUrl: `https://www.threads.net${canonicalPath}/embed`,
  };
}

/**
 * Decodes JSON/HTML escaped URLs commonly embedded in Threads page payloads.
 */
export function decodeEscapedUrl(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/\\u0026/gi, '&')
    .replace(/\\u002f/gi, '/')
    .replace(/\\u003d/gi, '=')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .trim();
}

function decodeHtmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number(dec)))
    .trim();
}

function getMetaContent(html, attrName, attrValue) {
  const escaped = attrValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern1 = new RegExp(
    `<meta[^>]+${attrName}=["']${escaped}["'][^>]+content=["']([^"']+)["']`,
    'i'
  );
  const pattern2 = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+${attrName}=["']${escaped}["']`,
    'i'
  );
  const match = html.match(pattern1) || html.match(pattern2);
  return match ? decodeHtmlEntities(match[1]) : null;
}

/**
 * Deduplicates extracted video candidates while keeping the highest-resolution version
 * for each distinct media asset (supports multi-video carousels).
 */
function deduplicateVideos(candidates) {
  const byAssetKey = new Map();

  for (const item of candidates) {
    const cleanUrl = decodeEscapedUrl(item.url);
    if (!cleanUrl || !isAllowedMediaHost(cleanUrl)) continue;

    let assetKey = cleanUrl;
    try {
      const parsed = new URL(cleanUrl);
      // Group variants by filename segment if available, otherwise pathname
      const segments = parsed.pathname.split('/').filter(Boolean);
      const lastSegment = segments[segments.length - 1] || parsed.pathname;
      assetKey = lastSegment;
    } catch {
      continue;
    }

    const width = Number(item.width) || 0;
    const height = Number(item.height) || 0;
    const score = width * height;

    const existing = byAssetKey.get(assetKey);
    if (!existing || score > existing.score) {
      byAssetKey.set(assetKey, {
        url: cleanUrl,
        width: width || null,
        height: height || null,
        score,
        source: item.source || 'html',
      });
    }
  }

  return Array.from(byAssetKey.values())
    .sort((a, b) => b.score - a.score)
    .map(({ url, width, height, source }, idx) => ({
      index: idx + 1,
      url,
      width,
      height,
      label: width && height ? `MP4 (${width}x${height})` : `MP4 #${idx + 1}`,
      source,
    }));
}

/**
 * Extracts public video URLs and basic metadata from a Threads HTML or embed document.
 */
export function extractMediaFromHtml(html, fallbackAuthor = null) {
  const candidates = [];
  if (!html || typeof html !== 'string') {
    return { videos: [], thumbnail: null, caption: null, author: fallbackAuthor };
  }

  // 1. Parse "video_versions": [ { "url": "...", "width": ..., "height": ... } ]
  const videoVersionsRegex = /"video_versions"\s*:\s*(\[[\s\S]*?\])/g;
  let match;
  while ((match = videoVersionsRegex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1]);
      if (Array.isArray(parsed)) {
        for (const v of parsed) {
          if (v && typeof v.url === 'string') {
            candidates.push({
              url: v.url,
              width: v.width,
              height: v.height,
              source: 'video_versions',
            });
          }
        }
      }
    } catch {
      // Ignore malformed JSON slices and continue with regex extractors
    }
  }

  // 2. Direct JSON string keys for playable video URLs
  const jsonUrlRegex =
    /"(?:video_url|playback_url|playable_url_quality_hd|playable_url)"\s*:\s*"(https?:[^"]+)"/g;
  while ((match = jsonUrlRegex.exec(html)) !== null) {
    candidates.push({ url: match[1], source: 'json_key' });
  }

  // 3. HTML5 <video> / <source> tags (common in /embed responses)
  const videoTagRegex = /<(?:video|source)[^>]+src=["'](https?:\/\/[^"']+)["']/gi;
  while ((match = videoTagRegex.exec(html)) !== null) {
    candidates.push({ url: match[1], source: 'html_tag' });
  }

  // 4. OpenGraph / Twitter video meta tags
  const ogVideo =
    getMetaContent(html, 'property', 'og:video:secure_url') ||
    getMetaContent(html, 'property', 'og:video') ||
    getMetaContent(html, 'name', 'twitter:player:stream');
  if (ogVideo) {
    candidates.push({ url: ogVideo, source: 'meta_tag' });
  }

  // 5. Fallback scan for direct Meta CDN .mp4 URLs in inline scripts
  if (candidates.length === 0) {
    const cdnMp4Regex =
      /https:\\?\/\\?\/[^"'\s<>\\]+(?:cdninstagram\.com|fbcdn\.net)[^"'\s<>]*?\.mp4[^"'\s<>]*/gi;
    while ((match = cdnMp4Regex.exec(html)) !== null) {
      candidates.push({ url: match[0], source: 'cdn_scan' });
    }
  }

  const rawThumb =
    getMetaContent(html, 'property', 'og:image') ||
    getMetaContent(html, 'name', 'twitter:image');
  const thumbnail =
    rawThumb && isAllowedMediaHost(decodeEscapedUrl(rawThumb))
      ? decodeEscapedUrl(rawThumb)
      : null;

  const caption =
    getMetaContent(html, 'property', 'og:description') ||
    getMetaContent(html, 'name', 'description');

  const ogTitle = getMetaContent(html, 'property', 'og:title');
  let author = fallbackAuthor;
  if (!author && ogTitle) {
    const authorMatch = ogTitle.match(/@([A-Za-z0-9._]+)/);
    if (authorMatch) author = authorMatch[1];
  }

  return {
    videos: deduplicateVideos(candidates),
    thumbnail,
    caption: caption ? caption.slice(0, 220) : null,
    author,
  };
}

async function fetchHtmlPage(url) {
  const response = await fetch(url, {
    method: 'GET',
    headers: BROWSER_HEADERS,
    redirect: 'follow',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) return null;
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
    return null;
  }
  return await response.text();
}

/**
 * Runs the multi-strategy Edge extractor for a public Threads post.
 */
export async function extractThreadsVideos(rawUrl) {
  const target = validateThreadsUrl(rawUrl);
  const endpoints = [target.embedUrl, target.canonicalUrl, target.altCanonicalUrl];

  let lastMeta = { thumbnail: null, caption: null, author: target.author };

  for (const endpoint of endpoints) {
    try {
      const html = await fetchHtmlPage(endpoint);
      if (!html) continue;

      const parsed = extractMediaFromHtml(html, target.author);
      if (parsed.thumbnail || parsed.caption || parsed.author) {
        lastMeta = {
          thumbnail: parsed.thumbnail || lastMeta.thumbnail,
          caption: parsed.caption || lastMeta.caption,
          author: parsed.author || lastMeta.author,
        };
      }

      if (parsed.videos.length > 0) {
        return {
          postId: target.postId,
          canonicalUrl: target.canonicalUrl,
          author: parsed.author || target.author,
          caption: parsed.caption || lastMeta.caption,
          thumbnail: parsed.thumbnail || lastMeta.thumbnail,
          videos: parsed.videos,
          strategy: endpoint.endsWith('/embed') ? 'embed' : 'public_html',
        };
      }
    } catch {
      // Try next strategy silently
    }
  }

  return {
    postId: target.postId,
    canonicalUrl: target.canonicalUrl,
    author: lastMeta.author,
    caption: lastMeta.caption,
    thumbnail: lastMeta.thumbnail,
    videos: [],
    strategy: 'none',
  };
}
