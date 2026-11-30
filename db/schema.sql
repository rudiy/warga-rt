-- ============================================================
-- SKEMA DATABASE: Sistem RT Digital
-- Auto-executed saat aplikasi pertama kali dijalankan.
-- ============================================================

-- Pelanggan / organisasi RW (hanya berarti di database MASTER; tiap
-- database organisasi hanya memakai baris id=1 miliknya sendiri)
CREATE TABLE IF NOT EXISTS organisasi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,                     -- mis. 'RW 05 Harapan Rudijaya'
  kode TEXT UNIQUE NOT NULL,              -- slug utk tautan daftar, mis. 'rw05'
  db TEXT NOT NULL DEFAULT 'master',      -- 'master' atau nama file db organisasi
  max_akun INTEGER,                       -- NULL = tanpa batas
  langganan_sampai TEXT,                  -- 'YYYY-MM-DD'; NULL = tanpa batas
  langganan_catatan TEXT DEFAULT '',
  aktif INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Pengaturan profil RW (baris tunggal; identitas RT ada di tabel rt)
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  nama_rt TEXT NOT NULL DEFAULT 'RT 05 / RW 03',
  nama_rw TEXT DEFAULT 'RW 03',
  nama_perumahan TEXT NOT NULL DEFAULT 'Perumahan Griya Asri',
  kelurahan TEXT DEFAULT 'Susukan',
  kecamatan TEXT DEFAULT 'Bekasi Timur',
  kota TEXT DEFAULT 'Kota Bekasi',
  provinsi TEXT DEFAULT 'Jawa Barat',
  kode_pos TEXT DEFAULT '17147',
  ketua_nama TEXT DEFAULT 'Budi Santoso',
  sekretaris_nama TEXT DEFAULT 'Rina Wijaya',
  bendahara_nama TEXT DEFAULT 'Agus Salim',
  telp TEXT DEFAULT '0812-3456-7890',
  email TEXT DEFAULT 'rt05griyaasri@example.com',
  logo_url TEXT DEFAULT '',
  -- Notifikasi WhatsApp (Fonnte)
  wa_enabled INTEGER NOT NULL DEFAULT 0,
  wa_token TEXT DEFAULT '',
  wa_reminder_day INTEGER NOT NULL DEFAULT 25   -- tanggal kirim pengingat iuran otomatis (1-28)
);

-- Daftar RT di lingkungan RW (tenant data)
CREATE TABLE IF NOT EXISTS rt (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT UNIQUE NOT NULL,              -- mis. 'RT 01'
  ketua TEXT, sekretaris TEXT, bendahara TEXT,
  telp TEXT, email TEXT, alamat TEXT,
  ttd_url TEXT DEFAULT '',                -- foto tanda tangan ketua ( utk surat digital )
  stempel_url TEXT DEFAULT '',            -- foto/log stempel RT
  aktif INTEGER NOT NULL DEFAULT 1
);

-- Pengguna aplikasi (Ketua/Admin, Bendahara, Sekretaris, Warga)
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  username TEXT UNIQUE,                 -- NIK atau nomor HP untuk login warga
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','bendahara','sekretaris','warga')),
  rt_id INTEGER REFERENCES rt(id),      -- NULL pada role admin = pengurus tingkat RW (lihat semua RT)
  kk_id INTEGER,                        -- untuk role warga: KK miliknya
  is_super INTEGER NOT NULL DEFAULT 0,  -- 1 = pemilik aplikasi (superadmin, lintas organisasi)
  phone TEXT,
  aktif INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Kartu Keluarga
CREATE TABLE IF NOT EXISTS kk (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rt_id INTEGER REFERENCES rt(id),
  nomor_kk TEXT UNIQUE NOT NULL,
  blok TEXT NOT NULL,                   -- blok/nomor rumah, mis. A-01
  alamat TEXT,
  status_hunian TEXT NOT NULL DEFAULT 'Tetap' CHECK (status_hunian IN ('Tetap','Kontrak','Kos')),
  tanggal_masuk TEXT,                   -- mulai tinggal
  tanggal_keluar TEXT,                  -- pindah/meninggal (kosong = aktif)
  status_keluarga TEXT NOT NULL DEFAULT 'Aktif' CHECK (status_keluarga IN ('Aktif','Pindah','Meninggal')),
  catatan TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Anggota keluarga / warga
CREATE TABLE IF NOT EXISTS warga (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kk_id INTEGER NOT NULL REFERENCES kk(id) ON DELETE CASCADE,
  nik TEXT UNIQUE NOT NULL,
  nama TEXT NOT NULL,
  tempat_lahir TEXT,
  tanggal_lahir TEXT,                   -- YYYY-MM-DD
  jenis_kelamin TEXT NOT NULL CHECK (jenis_kelamin IN ('L','P')),
  agama TEXT DEFAULT 'Islam',
  pekerjaan TEXT,
  status_keluarga TEXT DEFAULT 'Anggota' CHECK (status_keluarga IN ('Kepala Keluarga','Istri','Anak','Famili Lain','Kontrak/Kos')),
  whatsapp TEXT,
  status_kependudukan TEXT NOT NULL DEFAULT 'Tetap' CHECK (status_kependudukan IN ('Tetap','Kontrak','Kos')),
  no_kk_asal TEXT,                      -- untuk warga baru pindah masuk
  tanggal_pindah TEXT,
  catatan TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Master jenis iuran
CREATE TABLE IF NOT EXISTS iuran_type (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rt_id INTEGER REFERENCES rt(id),
  nama TEXT NOT NULL,                   -- mis. Iuran Kas RT
  jenis TEXT NOT NULL DEFAULT 'rutin' CHECK (jenis IN ('rutin','insidental')),
  jumlah INTEGER NOT NULL DEFAULT 0,    -- nominal per KK per bulan (rutin)
 aktif INTEGER NOT NULL DEFAULT 1,
  keterangan TEXT
);

-- Tagihan rutin bulanan per KK per iuran
CREATE TABLE IF NOT EXISTS iuran_tagihan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kk_id INTEGER NOT NULL REFERENCES kk(id) ON DELETE CASCADE,
  iuran_type_id INTEGER NOT NULL REFERENCES iuran_type(id),
  bulan INTEGER NOT NULL,               -- 1-12
  tahun INTEGER NOT NULL,
  jumlah INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'Belum' CHECK (status IN ('Belum','Lunas','Ditolak')),
  UNIQUE (kk_id, iuran_type_id, bulan, tahun)
);

-- Pengajuan pembayaran oleh warga (bukti transfer)
CREATE TABLE IF NOT EXISTS iuran_setoran (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kk_id INTEGER NOT NULL REFERENCES kk(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id),
  iuran_type_id INTEGER NOT NULL REFERENCES iuran_type(id),
  bulan INTEGER NOT NULL,
  tahun INTEGER NOT NULL,
  jumlah INTEGER NOT NULL,
  metode TEXT DEFAULT 'Transfer' CHECK (metode IN ('Transfer','Tunai','QRIS')),
  bukti_url TEXT,
  catatan TEXT,
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Diterima','Ditolak')),
  verifier_id INTEGER REFERENCES users(id),
  verified_at TEXT,
  nomor_kuitansi TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Buku Kas Umum (pemasukan & pengeluaran operasional)
CREATE TABLE IF NOT EXISTS kas_transaksi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rt_id INTEGER REFERENCES rt(id),
  tipe TEXT NOT NULL CHECK (tipe IN ('masuk','keluar')),
  tanggal TEXT NOT NULL,                -- YYYY-MM-DD
  kategori TEXT,                        -- Iuran, Kegiatan, Operasional, Bantuan, dll.
  keterangan TEXT NOT NULL,
  jumlah INTEGER NOT NULL,
  bukti_url TEXT,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Permohonan surat pengantar
CREATE TABLE IF NOT EXISTS surat_pengajuan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kk_id INTEGER NOT NULL REFERENCES kk(id) ON DELETE CASCADE,
  warga_id INTEGER REFERENCES warga(id), -- pemohon (anggota keluarga)
  user_id INTEGER REFERENCES users(id),
  jenis_surat TEXT NOT NULL,            -- Domisili, Pengantar KTP, SKTM, Izin Keramaian, Keterangan Usaha
  keperluan TEXT NOT NULL,
  data_tambahan TEXT,                   -- JSON opsional (mis. data usaha)
  status TEXT NOT NULL DEFAULT 'Diajukan' CHECK (status IN ('Diajukan','Diproses','Disetujui','Ditolak')),
  nomor_surat TEXT,                     -- auto saat disetujui, mis. 005/RT05/XI/2026
  catatan_pengurus TEXT,
  processed_by INTEGER REFERENCES users(id),
  processed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Kelompok ronda (per grup KK)
CREATE TABLE IF NOT EXISTS ronda_group (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rt_id INTEGER REFERENCES rt(id),
  nama TEXT NOT NULL,                   -- mis. Grup A
  kk_ids TEXT,                          -- CSV id KK yang ikut grup ini
  keterangan TEXT
);

-- Jadwal ronda per tanggal
CREATE TABLE IF NOT EXISTS ronda_jadwal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tanggal TEXT NOT NULL,                   -- YYYY-MM-DD
  rt_id INTEGER REFERENCES rt(id),
  grup_id INTEGER REFERENCES ronda_group(id),
  petugas TEXT,                         -- nama-nama yang bertugas malam itu
  pos TEXT,                             -- mis. Pos 1
  keterangan TEXT,
  UNIQUE (rt_id, tanggal)
);

-- Buku tamu / laporan kejadian keamanan
CREATE TABLE IF NOT EXISTS keamanan_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rt_id INTEGER REFERENCES rt(id),
  tanggal TEXT NOT NULL,
  waktu TEXT,
  jenis TEXT NOT NULL DEFAULT 'Laporan' CHECK (jenis IN ('Buku Tamu','Laporan Kejadian','Patroli')),
  nama_pelapor TEXT,
  tujuan TEXT,                          -- untuk buku tamu: siapa yang dikunjungi
  isi TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Pengumuman & agenda kegiatan
CREATE TABLE IF NOT EXISTS pengumuman (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rt_id INTEGER REFERENCES rt(id),
  tipe TEXT NOT NULL DEFAULT 'Pengumuman' CHECK (tipe IN ('Pengumuman','Agenda')),
  judul TEXT NOT NULL,
  isi TEXT NOT NULL,
  tanggal_acara TEXT,                   -- untuk agenda
  jam TEXT,
  lokasi TEXT,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Kotak aduan & aspirasi warga
CREATE TABLE IF NOT EXISTS aduan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kk_id INTEGER REFERENCES kk(id),
  user_id INTEGER REFERENCES users(id),
  judul TEXT NOT NULL,
  isi TEXT NOT NULL,
  kategori TEXT DEFAULT 'Lingkungan',
  foto_url TEXT,
  status TEXT NOT NULL DEFAULT 'Menunggu' CHECK (status IN ('Menunggu','Dikerjakan','Selesai')),
  balasan TEXT,
  replied_by INTEGER REFERENCES users(id),
  replied_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Inventaris aset RT
CREATE TABLE IF NOT EXISTS aset (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rt_id INTEGER REFERENCES rt(id),
  nama TEXT NOT NULL,
  kategori TEXT,                        -- Perabotan, Elektronik, Fasilitas Umum, Kebersihan
  jumlah INTEGER NOT NULL DEFAULT 1,
  kondisi TEXT NOT NULL DEFAULT 'Baik' CHECK (kondisi IN ('Baik','Rusak Ringan','Rusak Berat')),
  tahun_perolehan TEXT,
  keterangan TEXT
);

-- Riwayat peminjaman aset
CREATE TABLE IF NOT EXISTS aset_pinjam (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  aset_id INTEGER NOT NULL REFERENCES aset(id),
  kk_id INTEGER REFERENCES kk(id),
  peminjam TEXT NOT NULL,
  tanggal_pinjam TEXT NOT NULL,
  tanggal_kembali TEXT,
  status TEXT NOT NULL DEFAULT 'Dipinjam' CHECK (status IN ('Dipinjam','Kembali')),
  catatan TEXT
);

-- Log pengiriman WhatsApp (Fonnte). Dipakai untuk pencatatan & anti-duplikat pengingat bulanan.
CREATE TABLE IF NOT EXISTS wa_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kk_id INTEGER REFERENCES kk(id) ON DELETE CASCADE,
  tujuan TEXT NOT NULL,                 -- nomor WA yang dikirim
  jenis TEXT NOT NULL CHECK (jenis IN ('pengingat_iuran','kuitansi','blast_pengumuman')),
  periode TEXT,                         -- 'YYYY-MM' utk pengingat (kunci anti-duplikat), null utk lainnya
  ref_id INTEGER,                       -- id baris terkait (setoran / pengumuman)
  status TEXT NOT NULL CHECK (status IN ('sukses','gagal')),
  pesan TEXT NOT NULL,                  -- isi pesan yang dikirim
  detail TEXT,                          -- respons Fonnte / error
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- ============================================================
-- PBB (Pajak Bumi dan Bangunan Perdesan dan Perkotaan) — PEMANTAUAN SAJA.
-- Uang PBB disetor warga ke negara (bank/POS/kelurahan), bukan ke kas RT,
-- jadi tabel ini sengaja TIDAK berhubungan dengan kas_transaksi maupun
-- iuran_tagihan supaya laporan keuangan RT tidak terpengaruh.
-- ============================================================
CREATE TABLE IF NOT EXISTS pbb (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kk_id INTEGER NOT NULL REFERENCES kk(id) ON DELETE CASCADE,
  rt_id INTEGER REFERENCES rt(id),            -- disalin dari kk saat dibuat/diimpor
  tahun INTEGER NOT NULL,                     -- tahun pajak
  nop TEXT NOT NULL DEFAULT '',               -- Nomor Objek Pajak (18 digit)
  wajib_pajak TEXT NOT NULL DEFAULT '',       -- nama sebagaimana tertera di SPPT
  nominal INTEGER NOT NULL DEFAULT 0,         -- PBB-P2 terutang (Rp)
  status TEXT NOT NULL DEFAULT 'Belum' CHECK (status IN ('Belum','Lunas','Ditunda')),
  tanggal_bayar TEXT NOT NULL DEFAULT '',     -- YYYY-MM-DD
  bukti_url TEXT NOT NULL DEFAULT '',         -- scan SPPT / bukti setor (diunggah pengurus)
  catatan TEXT NOT NULL DEFAULT '',
  -- Konfirmasi warga: warga menandai sudah bayar + unggah bukti; pengurus boleh
  -- memverifikasi, tetapi status tetap bisa diubah pengurus kapan saja.
  konfirmasi TEXT NOT NULL DEFAULT 'Tidak' CHECK (konfirmasi IN ('Tidak','Diajukan','Diterima','Ditolak')),
  konfirmasi_bukti TEXT NOT NULL DEFAULT '',
  konfirmasi_catatan TEXT NOT NULL DEFAULT '',
  konfirmasi_oleh INTEGER REFERENCES users(id),
  konfirmasi_at TEXT,
  verifikasi_oleh INTEGER REFERENCES users(id),
  verifikasi_at TEXT,
  sumber TEXT NOT NULL DEFAULT 'manual' CHECK (sumber IN ('manual','impor')),
  -- Penanda pengingat WhatsApp (tidak memakai wa_log agar skema lama tidak berubah)
  ingat_periode TEXT NOT NULL DEFAULT '',     -- kunci anti-duplikat, mis. '2026'
  ingat_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE (kk_id, tahun, nop)
);

CREATE INDEX IF NOT EXISTS idx_warga_kk ON warga(kk_id);
CREATE INDEX IF NOT EXISTS idx_tagihan_bulan ON iuran_tagihan(tahun, bulan);
CREATE INDEX IF NOT EXISTS idx_kas_tanggal ON kas_transaksi(tanggal);
CREATE INDEX IF NOT EXISTS idx_setoran_status ON iuran_setoran(status);
CREATE INDEX IF NOT EXISTS idx_pbb_tahun ON pbb(tahun, status);
