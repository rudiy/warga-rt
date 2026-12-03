// Server statis untuk situs promosi (landing). Berdiri sendiri: tidak menyentuh
// aplikasi, tidak memakai database, tidak memakai session. Dipakai oleh Cloudflare
// Tunnel sebagai service http://127.0.0.1:<LANDING_PORT>.
//
// Jalankan:  pm2 start scripts/serve-landing.js --name landing
// Ganti lokasi/port lewat environment:  LANDING_ROOT, LANDING_PORT, LANDING_HOST
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(process.env.LANDING_ROOT || '/var/www/landing');
const PORT = Number(process.env.LANDING_PORT || 3010);
const HOST = process.env.LANDING_HOST || '127.0.0.1';

const TIPE = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};
// Halaman, CSS dan JS selalu dicek ulang: peramban dan Cloudflare mengirim If-None-Match
// dan mendapat 304 kalau file belum berubah, jadi hasil deploy langsung terlihat tanpa
// perlu purge cache. Hanya gambar dan font yang boleh disimpan seminggu (jarang berubah,
// dan paling berat untuk diunduh ulang).
const KACHEK_CEK_ULANG = 'no-cache';
const KACHEK_HEMAT = 'public, max-age=604800';
const EKSTENSI_HEMAT = new Set(['.webp', '.png', '.jpg', '.jpeg', '.gif', '.avif', '.svg', '.ico', '.woff2']);

function kirim(res, req, file, stat, kode) {
  const ext = path.extname(file).toLowerCase();
  const etag = 'W/"' + stat.size.toString(16) + '-' + Math.round(stat.mtimeMs).toString(16) + '"';
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag });
    return res.end();
  }
  res.writeHead(kode, {
    'Content-Type': TIPE[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': EKSTENSI_HEMAT.has(ext) ? KACHEK_HEMAT : KACHEK_CEK_ULANG,
    ETag: etag,
    'Last-Modified': stat.mtime.toUTCString(),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer((req, res) => {
  let url;
  try {
    url = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('alamat tidak valid');
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('hanya GET dan HEAD');
  }
  // file tersembunyi dan berkas konfigurasi tidak boleh ikut terunduh
  if (/(^|\/)\.[^/]/.test(url) || /\.conf$/i.test(url)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('ditolak');
  }

  const target = path.resolve(ROOT, '.' + (url === '/' ? '/index.html' : url));
  if (target !== ROOT && !target.startsWith(ROOT + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('ditolak');
  }

  fs.stat(target, (err, stat) => {
    if (!err && stat.isFile()) return kirim(res, req, target, stat, 200);
    if (!err && stat.isDirectory()) {
      const beranda = path.join(target, 'index.html');
      return fs.stat(beranda, (e2, s2) => (e2 ? lanjut(res, req) : kirim(res, req, beranda, s2, 200)));
    }
    // alamat lain: tampilkan beranda, sama seperti perilaku try_files di nginx
    return lanjut(res, req);
  });
});

function lanjut(res, req) {
  const beranda = path.join(ROOT, 'index.html');
  fs.stat(beranda, (e, s) => {
    if (e) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('beranda tidak ditemukan di ' + ROOT);
    }
    kirim(res, req, beranda, s, 200);
  });
}

if (!fs.existsSync(path.join(ROOT, 'index.html'))) {
  console.error('serve-landing: tidak ada index.html di ' + ROOT);
  console.error('  salin dulu:  sudo cp -a "/home/rudi/aplikasi warga/landing/." ' + ROOT + '/');
  process.exit(1);
}

server.listen(PORT, HOST, () => {
  console.log('serve-landing: ' + ROOT + ' di http://' + HOST + ':' + PORT);
});
