import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateThreadsUrl,
  decodeEscapedUrl,
  extractMediaFromHtml,
} from '../src/extractor.js';
import { isAllowedMediaHost, sanitizeFilename } from '../src/security.js';
import worker from '../src/worker.js';

test('validateThreadsUrl menerima format postingan Threads yang valid', () => {
  const res1 = validateThreadsUrl('https://www.threads.com/@zuck/post/C8abc123_X/?xmt=AQGz');
  assert.equal(res1.author, 'zuck');
  assert.equal(res1.postId, 'C8abc123_X');
  assert.equal(res1.canonicalUrl, 'https://www.threads.com/@zuck/post/C8abc123_X');
  assert.equal(res1.embedUrl, 'https://www.threads.net/@zuck/post/C8abc123_X/embed');

  const res2 = validateThreadsUrl('https://threads.net/t/D1xyz987');
  assert.equal(res2.author, null);
  assert.equal(res2.postId, 'D1xyz987');
});

test('validateThreadsUrl menolak tautan non-Threads atau non-HTTPS', () => {
  assert.throws(() => validateThreadsUrl('http://www.threads.net/@user/post/abc123'));
  assert.throws(() => validateThreadsUrl('https://instagram.com/p/abc123'));
  assert.throws(() => validateThreadsUrl('https://www.threads.com/@user'));
});

test('isAllowedMediaHost hanya mengizinkan domain CDN Meta HTTPS (anti-SSRF)', () => {
  assert.equal(
    isAllowedMediaHost('https://scontent-sin6-1.cdninstagram.com/v/t50.2886-16/video.mp4'),
    true
  );
  assert.equal(
    isAllowedMediaHost('https://video.fcgk18-1.fna.fbcdn.net/o1/v/t2/f2/m86/clip.mp4'),
    true
  );
  assert.equal(isAllowedMediaHost('http://scontent.cdninstagram.com/video.mp4'), false);
  assert.equal(isAllowedMediaHost('https://evil.example.com/video.mp4'), false);
  assert.equal(isAllowedMediaHost('https://127.0.0.1/video.mp4'), false);
});

test('decodeEscapedUrl mendekode URL JSON dan HTML entity dengan benar', () => {
  const raw =
    'https:\\/\\/scontent.cdninstagram.com\\/v\\/clip.mp4?oe=123\\u0026oh=456&amp;efg=789';
  assert.equal(
    decodeEscapedUrl(raw),
    'https://scontent.cdninstagram.com/v/clip.mp4?oe=123&oh=456&efg=789'
  );
});

test('extractMediaFromHtml mengekstrak video_versions dan memilih resolusi tertinggi', () => {
  const sampleHtml = `
    <html>
      <head>
        <meta property="og:description" content="Halo Threads &amp; dunia!" />
        <meta property="og:image" content="https://scontent.cdninstagram.com/v/thumb.jpg" />
      </head>
      <body>
        <script type="application/json">
          {"video_versions":[
            {"width":480,"height":854,"url":"https:\\/\\/scontent.cdninstagram.com\\/v\\/clip_a.mp4?q=low"},
            {"width":1080,"height":1920,"url":"https:\\/\\/scontent.cdninstagram.com\\/v\\/clip_a.mp4?q=hd"},
            {"width":720,"height":1280,"url":"https:\\/\\/video.fna.fbcdn.net\\/v\\/clip_b.mp4?q=hd"}
          ]}
        </script>
      </body>
    </html>
  `;
  const result = extractMediaFromHtml(sampleHtml, 'tester');
  assert.equal(result.author, 'tester');
  assert.equal(result.caption, 'Halo Threads & dunia!');
  assert.equal(result.videos.length, 2);
  assert.equal(result.videos[0].width, 1080);
  assert.equal(result.videos[0].url, 'https://scontent.cdninstagram.com/v/clip_a.mp4?q=hd');
  assert.equal(result.videos[1].width, 720);
});

test('sanitizeFilename membersihkan karakter tidak aman', () => {
  assert.equal(sanitizeFilename('../../evil name?.mp4'), 'evil_name_.mp4');
  assert.equal(sanitizeFilename('threads-ABC123'), 'threads-ABC123.mp4');
});

test('worker /api/health mengembalikan status Cloudflare Workers yang sehat', async () => {
  const req = new Request('https://example.workers.dev/api/health');
  const res = await worker.fetch(req, {});
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.runtime, 'cloudflare-workers');
});
