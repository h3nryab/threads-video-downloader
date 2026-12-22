# Threads Video Downloader — Cloudflare Workers Edition

Versi siap deploy ke **Cloudflare Workers (dengan Static Assets)** yang diadaptasi dari proyek referensi `threads-video-downloader`. Aplikasi ini tidak lagi membutuhkan Docker, Python, atau FFmpeg karena seluruh proses ekstraksi dan streaming MP4 berjalan langsung di **Cloudflare Edge** menggunakan Web Standards (`fetch` & Streams).

## Struktur Proyek

```text
threads-video-downloader-cloudflare/
├── wrangler.jsonc          # Konfigurasi Cloudflare Workers + Static Assets
├── package.json            # Skrip dev, deploy, dan test
├── .dev.vars.example       # Contoh variabel lingkungan opsional
├── public/                 # Frontend statis (disajikan langsung oleh Cloudflare Edge)
│   ├── index.html
│   ├── style.css
│   └── app.js
├── src/
│   ├── worker.js           # Router API (/api/health, /api/extract, /api/download)
│   ├── extractor.js        # Ekstraktor multi-strategi (embed, JSON HTML, OG meta)
│   └── security.js         # Anti-SSRF allowlist CDN Meta, sanitasi file, rate limit
└── test/
    └── extractor.test.mjs  # Unit test otomatis (node --test)
```

## Cara Deploy ke Cloudflare

### Opsi 1: Deploy Langsung via CLI (Wrangler)

Persyaratan: Node.js 18+ dan akun Cloudflare (paket Free sudah cukup).

```bash
npm install
npx wrangler login
npm run deploy
```

Setelah selesai, Wrangler akan menampilkan URL live aplikasi Anda, misalnya `https://threads-video-downloader.<subdomain>.workers.dev`.

### Opsi 2: Deploy Otomatis via GitHub & Cloudflare Dashboard

1. Unggah isi folder proyek ini ke repositori GitHub Anda.
2. Masuk ke **Cloudflare Dashboard → Workers & Pages → Create → Import a repository**.
3. Pilih repositori Anda. Cloudflare akan otomatis membaca `wrangler.jsonc`.
4. Biarkan **Build command** kosong (atau isi `npm test` jika ingin menjalankan unit test sebelum deploy) dan pastikan **Deploy command** adalah `npx wrangler deploy`.
5. Klik **Save and Deploy**.

### Menjalankan Secara Lokal

```bash
npm install
npm test
npm run dev
```

Buka `http://localhost:8787` di browser.

## Fitur & Adaptasi Cloudflare

- **Tanpa Disk & Hemat RAM**: Endpoint `/api/download` mengalirkan byte video langsung dari CDN Meta ke browser (`Response(upstream.body)`) sehingga tidak membebani batas memori Worker (128 MB).
- **Ekstraksi Multi-Strategi**: Mencoba endpoint `/embed`, halaman publik `threads.com`, dan `threads.net` untuk mem-parsing `video_versions`, tag `<video>`, serta meta OpenGraph. Mendukung video tunggal maupun carousel.
- **Keamanan & Anti-SSRF**: Hanya menerima tautan `https://threads.com` / `https://threads.net` untuk ekstraksi dan hanya mengizinkan streaming dari domain CDN Meta (`*.cdninstagram.com`, `*.fbcdn.net`).
- **Jalur Fallback Opsional (`EXTRACTOR_API_URL`)**: Karena Meta terkadang membatasi scraping langsung dari IP data center/edge, Anda bisa menambahkan secret/env `EXTRACTOR_API_URL` di Cloudflare Dashboard yang mengarah ke backend container `yt-dlp` jika sewaktu-waktu diperlukan:
  ```bash
  npx wrangler secret put EXTRACTOR_API_URL
  ```

## Batasan & Keamanan

- Hanya untuk postingan Threads **publik** yang boleh Anda simpan. Tidak mendukung akun privat, cookie login, atau bypass pembatasan akses.
- Untuk perlindungan trafik tinggi di produksi, disarankan juga mengaktifkan **Cloudflare WAF Rate Limiting Rule** pada path `/api/*` di Dashboard Cloudflare.
- Gunakan secara bertanggung jawab dan patuhi hak cipta serta ketentuan layanan yang berlaku.
