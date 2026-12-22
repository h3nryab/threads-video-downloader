const form = document.getElementById('downloadForm');
const input = document.getElementById('postUrl');
const button = document.getElementById('downloadBtn');
const statusBox = document.getElementById('status');
const resultCard = document.getElementById('resultCard');
const resultAuthor = document.getElementById('resultAuthor');
const resultCaption = document.getElementById('resultCaption');
const videoList = document.getElementById('videoList');
const clearBtn = document.getElementById('clearBtn');

// Register Service Worker so Chrome Android enables "Instal" (standalone PWA)
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

// Auto-fill URL when shared directly from the Threads app on Android (Web Share Target)
(function handleSharedIntent() {
  const params = new URLSearchParams(window.location.search);
  const sharedRaw = [params.get('url'), params.get('text'), params.get('title')]
    .filter(Boolean)
    .join(' ');
  const match = sharedRaw.match(/https:\/\/(?:www\.|m\.)?threads\.(?:net|com)\/[^\s]+/i);
  if (match) {
    input.value = match[0];
    window.history.replaceState({}, document.title, '/');
  }
})();

function showStatus(message, isError = false) {
  statusBox.hidden = false;
  statusBox.textContent = message;
  statusBox.className = 'status' + (isError ? ' error' : '');
}

function hideResult() {
  resultCard.hidden = true;
  videoList.innerHTML = '';
}

document.getElementById('pasteBtn').addEventListener('click', async () => {
  try {
    input.value = await navigator.clipboard.readText();
    input.focus();
  } catch {
    showStatus('Clipboard tidak dapat diakses. Tempel tautan secara manual pada kolom.', true);
  }
});

clearBtn.addEventListener('click', () => {
  hideResult();
  statusBox.hidden = true;
  input.value = '';
  input.focus();
});

async function triggerStreamDownload(payload, fallbackFilename, triggerBtn) {
  const originalText = triggerBtn ? triggerBtn.textContent : '';
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = 'Mengunduh…';
  }
  showStatus('Mengalirkan file MP4 melalui Cloudflare Edge…');

  try {
    const response = await fetch('/api/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const contentType = response.headers.get('content-type') || '';
    if (!response.ok) {
      const data = contentType.includes('application/json')
        ? await response.json()
        : { error: 'Download gagal.' };
      throw new Error(data.error || 'Download gagal.');
    }

    const blob = await response.blob();
    const disposition = response.headers.get('content-disposition') || '';
    const match = disposition.match(/filename="?([^";]+)"?/i);
    const filename = match ? match[1] : fallbackFilename;

    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);

    showStatus('Video berhasil diunduh. Periksa folder Download pada perangkat Anda.');
  } catch (err) {
    showStatus(err.message || 'Gagal mengunduh video.', true);
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = originalText;
    }
  }
}

function renderResult(data) {
  resultAuthor.textContent = data.author ? `@${data.author}` : `Postingan #${data.postId}`;
  resultCaption.textContent = data.caption || 'Video publik siap diunduh.';
  videoList.innerHTML = '';

  data.videos.forEach((video, idx) => {
    const item = document.createElement('div');
    item.className = 'video-item';

    const videoEl = document.createElement('video');
    videoEl.className = 'video-preview';
    videoEl.controls = true;
    videoEl.playsInline = true;
    videoEl.preload = 'metadata';
    if (data.thumbnail) videoEl.poster = data.thumbnail;
    videoEl.src = video.url;

    const actions = document.createElement('div');
    actions.className = 'video-actions';

    const badge = document.createElement('span');
    badge.className = 'video-badge';
    badge.textContent = video.label || `MP4 #${idx + 1}`;

    const btnGroup = document.createElement('div');
    btnGroup.className = 'btn-group';

    const filename =
      data.videos.length > 1
        ? `threads-${data.postId}-${idx + 1}.mp4`
        : `threads-${data.postId}.mp4`;

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'save-btn';
    saveBtn.textContent = '↓ Simpan MP4';
    saveBtn.addEventListener('click', () => {
      triggerStreamDownload({ mediaUrl: video.url, filename }, filename, saveBtn);
    });

    const openLink = document.createElement('a');
    openLink.className = 'open-link';
    openLink.href = video.url;
    openLink.target = '_blank';
    openLink.rel = 'noopener noreferrer';
    openLink.textContent = 'Buka Tab';

    btnGroup.appendChild(saveBtn);
    btnGroup.appendChild(openLink);
    actions.appendChild(badge);
    actions.appendChild(btnGroup);

    item.appendChild(videoEl);
    item.appendChild(actions);
    videoList.appendChild(item);
  });

  resultCard.hidden = false;
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = input.value.trim();
  if (!url) return;

  hideResult();
  button.disabled = true;
  button.innerHTML = '<span>◌</span> MEMERIKSA POSTINGAN…';
  showStatus('Sedang mengekstrak video dari postingan Threads publik…');

  try {
    const response = await fetch('/api/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });

    const data = await response.json();

    if (!response.ok) {
      if (data.hasFallback) {
        await triggerStreamDownload({ url }, `threads-${data.postId || 'video'}.mp4`, null);
        return;
      }
      throw new Error(data.error || 'Video tidak dapat diekstrak.');
    }

    renderResult(data);
    showStatus(
      `Ditemukan ${data.videos.length} video. Klik "Simpan MP4" untuk menyimpan ke perangkat.`
    );
  } catch (err) {
    showStatus(
      err.message ||
        'Gagal memproses tautan. Pastikan postingan publik dan berisi video.',
      true
    );
  } finally {
    button.disabled = false;
    button.innerHTML = '<span>↓</span> PERIKSA &amp; UNDUH VIDEO';
  }
});
