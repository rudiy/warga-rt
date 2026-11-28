# Sistem RT Digital 🏘️

Aplikasi web Full-Stack **Sistem Informasi Manajemen Warga & Kas RT** — modern, responsif (mobile-first), dan mudah digunakan oleh pengurus RT maupun warga.

## Tech Stack

| Lapisan | Teknologi |
|---|---|
| Backend | Node.js + Express.js |
| Database | SQLite (`better-sqlite3`), skema auto-init saat pertama kali dijalankan |
| Frontend | EJS + Bootstrap 5 + Bootstrap Icons + Chart.js (CDN) |
| Auth | Session (`express-session`) + hash password `bcryptjs` |
| Upload | Multer (bukti transfer, nota, foto aduan) |

## Struktur Folder

```
sistem-rt-digital/
├── server.js              # Entry point Express
├── config/db.js           # Koneksi SQLite + auto-migration schema.sql
├── db/
│   ├── schema.sql         # Skema seluruh tabel (auto-run)
│   └── seed.js            # Data dummy (admin, bendahara, sekretaris, 5 KK, transaksi)
├── middleware/auth.js     # RequireAuth + Role-Based Access Control
├── utils/helpers.js       # formatRp, tanggal, nomor surat, upload, CSV
├── routes/                # Definisi rute per modul
├── controllers/           # Logika per modul
├── views/
│   ├── partials/          # header (topbar+sidebar), footer (bottombar mobile)
│   ├── auth/  dashboard/  kk/  warga/  mutasi/
│   ├── iuran/ kas/        surat/ ronda/
│   ├── aduan/ aset/ pengaturan/
│   └── rt/                # halaman Daftar RT (pengurus RW)
└── public/
    ├── css/style.css      # Tema hijau-teal, mobile-first, CSS cetak surat
    ├── js/app.js
    └── uploads/           # File bukti transfer/nota/foto aduan
```

## Instalasi

1. Pastikan **Node.js ≥ 18** terpasang (`node -v`).
2. Buka terminal di folder ini, lalu:

   ```bash
   npm install
   ```

3. Jalankan server:

   ```bash
   npm start
   ```

   Saat pertama kali dijalankan, database `data.sqlite` dibuat otomatis dari `db/schema.sql` dan **data dummy di-seed otomatis**.

4. Buka browser: **http://localhost:3000**

> Variabel konfigurasi diletakkan di file **`.env`** di folder proyek (lihat `.env.example`): `PORT` (default 3000), `DB_PATH`, `SESSION_SECRET`, dan `APP_URL` (alamat publik aplikasi, dipakai untuk tautan kuitansi di pesan WhatsApp — contoh `https://warga.harapanrudijaya.my.id`). Nilai environment asli selalu menang atas `.env`.
> **Update dari versi lama:** jalankan `npm install` (menambah dependensi `xlsx` untuk impor Excel) lalu `pm2 restart` — migrasi kolom & tabel WhatsApp berjalan otomatis saat boot.
> Seed ulang manual (jika database kosong): `npm run seed`.

## Akun Demo

| Role | Login | Password |
|---|---|---|
| **Admin/Pengurus RW** (semua RT) | `admin` | `admin123` |
| Bendahara RT 05 | `bendahara` | `bendahara123` |
| Sekretaris RT 05 | `sekretaris` | `sekretaris123` |
| Bendahara RT 06 | `bendahara06` | `bendahara123` |
| Ketua RT 06 | `rt06` | `admin123` |
| Warga (KK A-01, RT 05) | NIK `3213011203000011` | `warga123` |

Warga juga bisa login dengan **nomor HP** terdaftar, atau mendaftar sendiri via **Registrasi** dengan NIK/HP yang sudah didata Sekretaris.

## Setup Data Asli (hapus data dummy)

`node scripts/setup-asli.js --yes` — sekali jalan di server produksi: mencadangkan DB ke `data.backup-<waktu>.sqlite`, menghapus SEMUA data demo + file upload dummy, lalu membuat:

| Username | Nama | Level |
|---|---|---|
| `superadmin` | Super Admin | RW — kelola semua |
| `kobir` | Kobir (Ketua RW 05) | RW — kelola semua |
| `rt01` / `rt02` / `rt03` | Ketua RT 01–03 | hanya RT-nya |
| `harjo` | Harjo | hanya RT 04 |
| `maskuri` | Maskuri | hanya RT 05 |

Password awal semua akun `admin123` — **segera ganti** lewat dashboard (Ganti Password). Profil settings ikut diubah ke RW 05. Setelah itu isi data warga/KK/iuran lewat menu masing-masing.

## Multi-RT — Satu Aplikasi untuk Se-RW

Aplikasi dirancang untuk **satu RW dengan banyak RT** (mis. RW 03 dengan RT 05 & RT 06):

- **Data terpisah per RT**: warga/KK, jenis iuran, matriks tagihan, buku kas & saldo, jadwal ronda, aset, aduan — semua punya kolom `rt_id`.
- **Kas per RT**: setiap RT punya buku kas dan saldonya sendiri; setoran warga RT X masuk ke kas RT X.
- **Pengurus RT hanya melihat RT-nya sendiri** (bendahara/sekretaris/ketua RT terikat `rt_id` akunnya). **Admin RW** (login `admin`) melihat gabungan semua RT, bisa menyaring ke satu RT lewat dropdown di kanan atas, dan mengelola daftar RT via menu **Daftar RT** (`/rt-admin`).
- **Kop & nomor surat per RT**: surat dicetak dengan identitas RT pemohon (kode, ketua, alamat) dan bernomor `002/RT06/XI/2026` — penomoran urut sendiri per RT.
- **Pengumuman dua level**: pengumuman khusus satu RT, atau pengumuman tingkat RW (untuk semua RT).
- **Upgrade otomatis**: database lama (single-RT) dimigrasi otomatis saat aplikasi dijalankan — seluruh data lama menjadi milik RT pertama yang dibuat dari profil di Pengaturan, tanpa ada data yang hilang.

## Fitur

### 👨‍👩‍👧‍👦 Kependudukan
- CRUD Kartu Keluarga (nomor KK, blok, status hunian Tetap/Kontrak/Kos).
- CRUD Anggota Keluarga lengkap (NIK, ttl, agama, pekerjaan, WhatsApp, dst).
- Pencarian cepat nama/NIK/blok + filter tetap vs kontrak; detail profil KK + statistik keluarga.
- Dashboard demografi: total KK, jiwa, rasio L/P, balita & lansia.
- **Mutasi warga**: pindah, meninggal, warga datang baru, reaktivasi.

### 💰 Kas & Iuran
- Master jenis iuran rutin (Kas RT, Sampah, Keamanan) & insidental.
- **Matriks tagihan bulanan** per KK (Jan–Des) dengan warna Lunas/Belum/Tunggak.
- Warga mengajukan pembayaran + **unggah foto bukti transfer/QRIS**; Bendahara memverifikasi (Terima/Tolak) atau mencatat tunai.
- Buku Kas Umum dengan kategori, bukti nota, dan saldo real-time.
- Laporan keuangan + grafik arus kas, **Cetak PDF** (print) dan **Export CSV/Excel**.
- Transparansi saldo kas untuk seluruh warga di dashboard.

### 📄 Surat Pengantar Digital
- Warga mengajukan Domisili, Pengantar KTP/KK, SKTM, Izin Keramaian, Keterangan Usaha.
- Sekretaris/Ketua review → **nomor surat otomatis** (001/RT05/XI/2026).
- Halaman cetak resmi dengan **kop surat RT**, ruang tanda tangan & placeholder QR verifikasi.

### 🌙 Ronda & Keamanan
- Grup ronda per KK + **generator jadwal otomatis** (rotasi mingguan).
- Banner "Jadwal Ronda Malam Ini" di dashboard & halaman ronda.
- Buku tamu dan laporan kejadian keamanan.

### 📢 Komunitas
- Papan pengumuman & agenda (kerja bakti, rapat, posyandu).
- Kotak aduan warga dengan foto + status penanganan & balasan pengurus.
- Inventaris aset RT + riwayat peminjaman.

### 📥 Impor Massal KK & Warga
- Menu **Impor** di halaman Data KK (`/kk/import`) untuk mengisi banyak warga sekaligus dari **Excel (.xlsx/.xls) atau CSV**.
- Satu baris = satu warga; baris dengan `nomor_kk` sama otomatis dikelompokkan ke KK yang sama (KK baru dibuat otomatis).
- Header fleksibel (sinonim: `no_kk`, `jk`, `hp`/`wa`/`telepon`, dll), tanggal DD/MM/YYYY atau YYYY-MM-DD, deduplikasi lewat NIK.
- Unduh **template CSV** siap isi; laporan baris berhasil/dilewati/gagal beserta alasannya.
- ⚠️ Di Excel, set kolom **NIK & Nomor KK sebagai Teks** (atau ekspor ke CSV) agar 16 digit tidak berubah jadi notasi ilmiah.

### 📲 Notifikasi WhatsApp Otomatis (Fonnte)
- Diaktifkan di **Pengaturan › Notifikasi WhatsApp**: isi Token Fonnte (dari [fonnte.com](https://www.fonnte.com)), tentukan **tanggal pengingat** (1–28), lalu aktifkan.
- **Pengingat iuran bulanan otomatis** ke nomor WA Kepala Keluarga yang belum lunas (sekali per bulan, cek rutin tiap jam). Tersedia juga tombol **Pengingat WA** manual di matriks iuran.
- **Kuitansi digital otomatis** terkirim saat pembayaran diterima/diverifikasi.
- **Blast pengumuman** via centang saat membuat pengumuman (jangkauan mengikuti RT pengumuman).
- Semua pesan dicatat di **Log WhatsApp** (Pengaturan) + ada **tes kirim**. Butuh `APP_URL` di `.env` agar tautan kuitansi di pesan WA benar.

### 🧾 Cetak Kuitansi Thermal (58mm/80mm)
- Untuk bendahara yang menarik iuran **keliling (door-to-door)** dengan HP + printer Bluetooth.
- Pembayaran tunai langsung membuka halaman kuitansi siap cetak; lebar **58mm/80mm** bisa diganti, tombol **Cetak** memakai dialog print browser.

## RBAC — Ringkas Hak Akses

| Menu | Ketua RT | Bendahara | Sekretaris | Warga |
|---|---|---|---|---|
| Dashboard demografi & kas | ✔ | ✔ | ✔ | keluarga sendiri |
| Data KK / Warga / Mutasi | ✔ | baca | ✔ | – |
| Iuran, verifikasi, buku kas | ✔ | ✔ | – | bayar & riwayat sendiri |
| Laporan keuangan & export | ✔ | ✔ | – | lihat saldo |
| Surat pengantar | ✔ | – | ✔ | ajukan & cetak sendiri |
| Ronda, pengumuman, aduan | ✔ | aduan | ✔ | jadwal, lihat, buat aduan |
| Aset RT | ✔ | – | ✔ | lihat & pinjam |
| Manajemen user & profil RT | ✔ | – | – | – |

## Catatan Produksi
- Ganti `SESSION_SECRET` via environment variable.
- Folder `public/uploads` berisi data pengguna — backup bersama `data.sqlite`.
- Untuk MySQL, ganti `config/db.js` dengan `mysql2` — skema tabel dapat dialihbahasakan 1:1.
