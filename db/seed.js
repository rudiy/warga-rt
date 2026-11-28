// Seeder data dummy — dijalankan otomatis jika database masih kosong,
// atau manual dengan: npm run seed
// Struktur: 1 RW dengan 2 RT (RT 05 & RT 06) untuk menguji pemisahan data per RT.
const bcrypt = require('bcryptjs');
const db = require('../config/db');

function seedIfEmpty() {
  const u = db.prepare('SELECT COUNT(*) AS c FROM users').get();
  if (u.c > 0) return false;
  seed();
  return true;
}

function seed() {
  const hash = (p) => bcrypt.hashSync(p, 10);
  const insUser = db.prepare('INSERT INTO users (nama, username, password_hash, role, rt_id, kk_id, phone) VALUES (?,?,?,?,?,?,?)');

  db.prepare("UPDATE settings SET nama_rw = 'RW 03', nama_rt = 'RT 05 / RW 03' WHERE id = 1").run();

  // ---- 2 RT ----
  const insRt = db.prepare('INSERT INTO rt (kode, ketua, sekretaris, bendahara, telp, alamat) VALUES (?,?,?,?,?,?)');
  const rt05 = insRt.run('RT 05', 'Budi Santoso', 'Rina Wijaya', 'Agus Salim', '0812-3456-7890', 'Jl. Melati blok A-B').lastInsertRowid;
  const rt06 = insRt.run('RT 06', 'Sutrisno Halim', 'Dewi Anggraini', 'Hadi Nugroho', '0813-1111-2222', 'Jl. Anggrek blok B-C').lastInsertRowid;

  // ---- Akun pengurus ----
  insUser.run('Andi Wijaya (Admin RW)', 'admin', hash('admin123'), 'admin', null, null, '081234567000');   // melihat semua RT
  insUser.run('Agus Salim', 'bendahara', hash('bendahara123'), 'bendahara', rt05, null, '081234567002');
  insUser.run('Rina Wijaya', 'sekretaris', hash('sekretaris123'), 'sekretaris', rt05, null, '081234567003');
  insUser.run('Hadi Nugroho', 'bendahara06', hash('bendahara123'), 'bendahara', rt06, null, '081234567012');
  insUser.run('Sutrisno Halim', 'rt06', hash('admin123'), 'admin', rt06, null, '081234567013');            // Ketua RT 06

  // ---- 5 KK: 3 di RT 05, 2 di RT 06 ----
  const kkData = [
    { rt: rt05, no: '3213011203000001', blok: 'A-01', status: 'Tetap', kepala: ['Joko Susilo', '3213011203000011', 'L'], istri: ['Sri Lestari', '3213011203000012', 'P'], anak: [['Maya Susilo', '3213010508000013', 'P', '2008-05-10'], ['Bayu Susilo', '3213011711150014', 'L', '2015-11-17']] },
    { rt: rt05, no: '3213011203000002', blok: 'A-02', status: 'Tetap', kepala: ['Dedi Kurnia', '3213011203000021', 'L'], istri: ['Yuni Kurnia', '3213011203000022', 'P'], anak: [] },
    { rt: rt05, no: '3213011203000003', blok: 'B-01', status: 'Kontrak', kepala: ['Andi Pratama', '3213011203000031', 'L'], istri: ['Lina Pratama', '3213011203000032', 'P'], anak: [['Raka Pratama', '3213010102240033', 'L', '2024-02-01']] },
    { rt: rt06, no: '3213011203000004', blok: 'B-02', status: 'Tetap', kepala: ['Hendra Gunawan', '3213011203000041', 'L'], istri: ['Ratna Gunawan', '3213011203000042', 'P'], anak: [['Sari Gunawan', '3213011203000043', 'P', '1958-03-12']] },
    { rt: rt06, no: '3213011203000005', blok: 'C-01', status: 'Kos', kepala: ['Tono Suharto', '3213011203000051', 'L'], istri: null, anak: [] },
  ];
  const insKk = db.prepare('INSERT INTO kk (rt_id, nomor_kk, blok, alamat, status_hunian, tanggal_masuk) VALUES (?,?,?,?,?,?)');
  const insWarga = db.prepare('INSERT INTO warga (kk_id, nik, nama, tempat_lahir, tanggal_lahir, jenis_kelamin, agama, pekerjaan, status_keluarga, whatsapp, status_kependudukan) VALUES (?,?,?,?,?,?,?,?,?,?,?)');

  const kks = [];
  for (const k of kkData) {
    const kkId = insKk.run(k.rt, k.no, k.blok, 'Jl. Melati No. ' + k.blok, k.status, '2020-01-01').lastInsertRowid;
    kks.push({ id: kkId, rt: k.rt });
    insWarga.run(kkId, k.kepala[1], k.kepala[0], 'Bandung', '1980-03-12', k.kepala[2], 'Islam', 'Swasta', 'Kepala Keluarga', '0812345670' + kkId, 'Tetap');
    if (k.istri) insWarga.run(kkId, k.istri[1], k.istri[0], 'Jakarta', '1983-07-22', k.istri[2], 'Islam', 'Ibu Rumah Tangga', 'Istri', '0812345671' + kkId, k.status);
    for (const a of k.anak) insWarga.run(kkId, a[1], a[0], 'Bekasi', a[3], a[2], 'Islam', a[3] > '2020-01-01' ? '-' : 'Pelajar', 'Anak', '', k.status);
    db.prepare('INSERT INTO users (nama, username, password_hash, role, rt_id, kk_id, phone) VALUES (?,?,?,?,?,?,?)')
      .run(k.kepala[0], k.kepala[1], hash('warga123'), 'warga', k.rt, kkId, '0812345670' + kkId);
  }
  const kkRt = (rt) => kks.filter((k) => k.rt === rt).map((k) => k.id);

  // ---- Jenis iuran per RT ----
  const insType = db.prepare('INSERT INTO iuran_type (rt_id, nama, jenis, jumlah, keterangan) VALUES (?,?,?,?,?)');
  const types = {}; // [rt][nama] = id
  for (const rt of [rt05, rt06]) {
    types[rt] = {
      kas: insType.run(rt, 'Iuran Kas RT', 'rutin', 50000, 'Iuran bulanan operasional RT').lastInsertRowid,
      sampah: insType.run(rt, 'Uang Sampah', 'rutin', 25000, 'Pengangkutan sampah 2x/minggu').lastInsertRowid,
      keamanan: insType.run(rt, 'Uang Keamanan/Ronda', 'rutin', 15000, 'Honor satpam & operasional pos ronda').lastInsertRowid,
    };
  }
  insType.run(rt05, 'Sumbangan 17-an', 'insidental', 100000, 'Sukarela, HUT RI');

  // ---- Tagihan Jan–Nov 2026 per KK (menggunakan jenis iuran RT-nya) ----
  const insTag = db.prepare('INSERT INTO iuran_tagihan (kk_id, iuran_type_id, bulan, tahun, jumlah, status) VALUES (?,?,?,?,?,?)');
  const now = new Date();
  const polaLunas = [true, true, false, false, false]; // KK 0-1 rajin, KK 2 sedang, KK 3-4 menunggak
  kks.forEach(({ id: kkId, rt }, i) => {
    for (let bulan = 1; bulan <= now.getMonth() + 1; bulan++) {
      for (const key of ['kas', 'sampah', 'keamanan']) {
        const jumlah = [50000, 25000, 15000][['kas', 'sampah', 'keamanan'].indexOf(key)];
        const lunas = polaLunas[i] ? bulan <= now.getMonth() - 1 : (i === 2 ? bulan <= now.getMonth() - 3 : bulan <= now.getMonth() - 7);
        insTag.run(kkId, types[rt][key], bulan, now.getFullYear(), jumlah, lunas ? 'Lunas' : 'Belum');
      }
    }
  });

  // ---- Setoran pending (1 per RT, utk diverifikasi bendahara masing-masing) ----
  const insSetor = db.prepare('INSERT INTO iuran_setoran (kk_id, user_id, iuran_type_id, bulan, tahun, jumlah, metode, bukti_url, status) VALUES (?,?,?,?,?,?,?,?,?)');
  insSetor.run(kkRt(rt05)[0], null, types[rt05].kas, now.getMonth() + 1, now.getFullYear(), 50000, 'Transfer', '', 'Pending');
  insSetor.run(kkRt(rt06)[0], null, types[rt06].sampah, now.getMonth() + 1, now.getFullYear(), 25000, 'QRIS', '', 'Pending');

  // ---- Buku kas per RT (RT 06 lebih kecil) ----
  const insKas = db.prepare('INSERT INTO kas_transaksi (rt_id, tipe, tanggal, kategori, keterangan, jumlah, user_id) VALUES (?,?,?,?,?,?,?)');
  const pad = (x) => String(x).padStart(2, '0');
  const ym = (m) => `${now.getFullYear()}-${pad(m)}-10`;
  for (let m = 1; m <= now.getMonth(); m++) {
    insKas.run(rt05, 'masuk', ym(m), 'Iuran', `Penerimaan iuran warga RT 05 bulan ${ym(m)}`, 380000 + m * 15000, 2);
    insKas.run(rt06, 'masuk', ym(m), 'Iuran', `Penerimaan iuran warga RT 06 bulan ${ym(m)}`, 150000 + m * 10000, 4);
  }
  insKas.run(rt05, 'keluar', ym(2), 'Kebersihan', 'Pembelian tempat sampah & sapu', 350000, 2);
  insKas.run(rt05, 'keluar', ym(4), 'Keamanan', 'Perbaikan lampu pos ronda', 180000, 2);
  insKas.run(rt05, 'keluar', ym(6), 'Kegiatan', 'Konsumsi rapat RT bulanan', 275000, 2);
  insKas.run(rt06, 'keluar', ym(3), 'Kebersihan', 'Sewa gerobak sampah', 200000, 4);
  insKas.run(rt06, 'keluar', ym(5), 'Kegiatan', 'Konsumsi kerja bakti', 120000, 4);

  // ---- Surat pengantar (nomor per RT) ----
  const insSurat = db.prepare('INSERT INTO surat_pengajuan (kk_id, warga_id, jenis_surat, keperluan, status, nomor_surat, catatan_pengurus, processed_by, processed_at) VALUES (?,?,?,?,?,?,?,?,?)');
  const w1 = db.prepare('SELECT id FROM warga WHERE kk_id=? AND status_keluarga=?').get(kkRt(rt05)[0], 'Kepala Keluarga').id;
  const w4 = db.prepare('SELECT id FROM warga WHERE kk_id=? AND status_keluarga=?').get(kkRt(rt06)[0], 'Kepala Keluarga').id;
  insSurat.run(kkRt(rt05)[0], w1, 'Surat Keterangan Domisili', 'Persyaratan administrasi sekolah anak', 'Disetujui', '001/RT05/IX/2026', 'Sudah dicetak', 3, now.toISOString());
  insSurat.run(kkRt(rt06)[0], w4, 'Pengantar KTP', 'Perpanjangan KTP elektronik', 'Diajukan', null, null, null, null);

  // ---- Ronda per RT ----
  const insGrup = db.prepare('INSERT INTO ronda_group (rt_id, nama, kk_ids, keterangan) VALUES (?,?,?,?)');
  const gA = insGrup.run(rt05, 'Grup A RT 05', kkRt(rt05).join(','), 'Blok A dan B-01').lastInsertRowid;
  const gB = insGrup.run(rt06, 'Grup A RT 06', kkRt(rt06).join(','), 'Blok B-02 dan C-01').lastInsertRowid;
  const insJadwal = db.prepare('INSERT INTO ronda_jadwal (rt_id, tanggal, grup_id, petugas, pos, keterangan) VALUES (?,?,?,?,?,?)');
  for (let i = 0; i < 14; i++) {
    const d = new Date(); d.setDate(d.getDate() + i);
    const tanggal = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    insJadwal.run(rt05, tanggal, gA, i % 2 === 0 ? 'Joko Susilo, Dedi Kurnia' : 'Andi Pratama, Joko Susilo', i % 3 === 0 ? 'Pos 1' : 'Pos 2', '');
    insJadwal.run(rt06, tanggal, gB, i % 2 === 0 ? 'Hendra Gunawan' : 'Tono Suharto, Hendra Gunawan', 'Pos 1', '');
  }

  const insLog = db.prepare('INSERT INTO keamanan_log (rt_id, tanggal, waktu, jenis, nama_pelapor, tujuan, isi) VALUES (?,?,?,?,?,?,?)');
  insLog.run(rt05, `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(Math.max(1, now.getDate() - 3))}`, '22:15', 'Laporan Kejadian', 'Joko Susilo', '', 'Terdengar suara mencurigakan di blok A, sudah dicek ronda, aman.');
  insLog.run(rt06, `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`, '19:30', 'Buku Tamu', 'Kurir paket', 'Bpk. Hendra (B-02)', 'Mengantar paket, diterima keluarga.');

  // ---- Pengumuman: 1 tingkat RW (rt_id NULL = utk semua RT) + per RT ----
  const insPeng = db.prepare('INSERT INTO pengumuman (rt_id, tipe, judul, isi, tanggal_acara, jam, lokasi, user_id) VALUES (?,?,?,?,?,?,?,?)');
  insPeng.run(null, 'Pengumuman', 'Posko Kebersihan Minggu Ini', 'Pengangkutan sampah dimundurkan ke pukul 09.00 WIB karena hari libur nasional. Berlaku untuk semua RT di RW 03.', null, null, null, 3);
  insPeng.run(rt05, 'Agenda', 'Rapat Warga Bulanan RT 05', 'Pembahasan program kerja dan laporan kas bulanan.', `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(Math.min(28, now.getDate() + 4))}`, '19.30', 'Pos Ronda Blok A', 3);
  insPeng.run(rt05, 'Agenda', 'Kerja Bakti Bersih Lingkungan', 'Kerja bakti pembersihan saluran air dan taman blok A-B. Bawa alat kebersihan masing-masing.', `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(Math.min(28, now.getDate() + 7))}`, '07.00', 'Lapangan Blok B', 1);
  insPeng.run(rt06, 'Agenda', 'Posyandu Balita & Lansia RT 06', 'Posyandu rutin: imunisasi balita dan cek kesehatan lansia.', `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(Math.min(28, now.getDate() + 10))}`, '08.00', 'Posyandu RW 03', 4);

  // ---- Aduan ----
  const insAduan = db.prepare('INSERT INTO aduan (kk_id, judul, isi, kategori, status, balasan, replied_by, replied_at) VALUES (?,?,?,?,?,?,?,?)');
  insAduan.run(kkRt(rt05)[0], 'Lampu jalan mati', 'Lampu jalan di depan rumah A-01 sudah 3 hari mati, gelap sekali kalau malam.', 'Infrastruktur', 'Dikerjakan', 'Sudah dicek teknisi, penggantian lampu dijadwalkan minggu ini.', 1, now.toISOString());
  insAduan.run(kkRt(rt06)[0], 'Saluran air mampet', 'Got di blok C mampet dan mulai berbau, sepertinya penuh sampah.', 'Lingkungan', 'Menunggu', null, null, null);

  // ---- Aset per RT ----
  const insAset = db.prepare('INSERT INTO aset (rt_id, nama, kategori, jumlah, kondisi, tahun_perolehan, keterangan) VALUES (?,?,?,?,?,?,?)');
  const aTenda = insAset.run(rt05, 'Tenda hajatan 5x5', 'Fasilitas Umum', 4, 'Baik', '2021', '').lastInsertRowid;
  const aKursi = insAset.run(rt05, 'Kursi plastik', 'Perabotan', 60, 'Rusak Ringan', '2019', 'Beberapa patah, menunggu penggantian').lastInsertRowid;
  const aSound = insAset.run(rt06, 'Sound system', 'Elektronik', 1, 'Baik', '2023', '').lastInsertRowid;
  const aKeranda = insAset.run(rt06, 'Keranda jenazah', 'Fasilitas Umum', 2, 'Baik', '2018', '').lastInsertRowid;

  const insPinjam = db.prepare('INSERT INTO aset_pinjam (aset_id, kk_id, peminjam, tanggal_pinjam, tanggal_kembali, status, catatan) VALUES (?,?,?,?,?,?,?)');
  insPinjam.run(aKursi, kkRt(rt05)[1], 'Dedi Kurnia', `${now.getFullYear()}-09-20`, `${now.getFullYear()}-09-22`, 'Kembali', 'Acara aqiqah');
  insPinjam.run(aSound, kkRt(rt06)[0], 'Hendra Gunawan', `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(Math.max(1, now.getDate() - 2))}`, null, 'Dipinjam', 'Kenduri keluarga');

  console.log('Seeder selesai: 2 RT (RT 05 & RT 06), admin RW, pengurus per RT, 5 KK, kas & iuran per RT.');
}

module.exports = { seed, seedIfEmpty };

if (require.main === module) {
  if (!seedIfEmpty()) console.log('Database sudah berisi data, seeding dilewati.');
}
