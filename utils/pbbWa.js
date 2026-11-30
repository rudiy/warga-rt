// Pengingat WhatsApp khusus PBB. Sengaja file terpisah dari utils/wa.js supaya
// alur pengingat iuran yang sudah berjalan tidak berubah sama sekali.
// Penanda anti-duplikat disimpan pada kolom pbb.ingat_periode / pbb.ingat_at,
// bukan di tabel wa_log (CHECK jenis pada wa_log di database pelanggan lama
// hanya mengenal 'pengingat_iuran', 'kuitansi', 'blast_pengumuman').
const db = require('../config/db');
const H = require('../utils/helpers');
const wa = require('./wa');

function rtKode(row) {
  const s = db.prepare('SELECT kode FROM rt WHERE id = ?').get(row.rt_id) || {};
  return s.kode || ((db.prepare('SELECT nama_rt FROM settings WHERE id=1').get() || {}).nama_rt || 'RT');
}

function pesanPbb(nama, blok, rtKd, daftar, tahun) {
  const total = daftar.reduce((a, r) => a + (r.nominal || 0), 0);
  const rincian = daftar.map((r) => `• ${r.nop ? 'NOP ' + r.nop + ': ' : ''}${H.formatRp(r.nominal)}`).join('\n');
  return `*PENGINGAT PBB ${rtKd}*\n` +
    `Yth. ${nama || 'Warga'} (${blok || '-'})\n\n` +
    `PBB-P2 tahun ${tahun} belum tercatat lunas:\n${rincian}\n` +
    `_Total: ${H.formatRp(total)}_\n\n` +
    `Silakan bayar ke bank/POS/kelurahan atau marketplace, lalu buka menu PBB di aplikasi dan tandai SUDAH BAYAR beserta bukti transfernya agar tercatat pengurus. Terima kasih 🙏`;
}

// Satu pesan per KK (bisa lebih dari satu NOP). rtId null = semua RT dalam scope.
async function kirimPengingat(rtId, tahun, opsi) {
  const c = wa.cfg();
  if (!c.enabled) return { skipped: true, reason: 'WhatsApp belum diaktifkan di Pengaturan.' };
  const force = !!(opsi && opsi.force);
  const periode = String(tahun);

  const rows = db.prepare(`
    SELECT p.id, p.kk_id, p.nop, p.nominal, p.ingat_periode, k.blok, k.rt_id,
           COALESCE(w.nama, '(tanpa nama)') AS nama, w.whatsapp AS whatsapp
    FROM pbb p
    JOIN kk k ON k.id = p.kk_id
    LEFT JOIN warga w ON w.kk_id = k.id AND w.status_keluarga = 'Kepala Keluarga'
    WHERE p.status = 'Belum' AND p.tahun = ? AND k.status_keluarga = 'Aktif'
      AND (? IS NULL OR k.rt_id = ?)
    ORDER BY p.kk_id, p.nop`).all(tahun, rtId, rtId);

  const perKk = new Map();
  for (const r of rows) {
    if (!perKk.has(r.kk_id)) perKk.set(r.kk_id, []);
    perKk.get(r.kk_id).push(r);
  }

  let sent = 0, skip = 0, fail = 0;
  for (const daftar of perKk.values()) {
    const head = daftar[0];
    if (!force && daftar.some((r) => r.ingat_periode === periode)) { skip++; continue; }
    const to = wa.normalizePhone(head.whatsapp);
    if (!to) { skip++; continue; }
    const pesan = pesanPbb(head.nama, head.blok, rtKode(head), daftar, tahun);
    const r = await wa.fonnteSend(c.token, to, pesan);
    if (r.ok) {
      for (const d of daftar) db.prepare("UPDATE pbb SET ingat_periode=?, ingat_at=datetime('now','localtime') WHERE id=?").run(periode, d.id);
      sent++;
    } else fail++;
  }
  return { sent, skip, fail, kk: perKk.size };
}

module.exports = { kirimPengingat, pesanPbb };
