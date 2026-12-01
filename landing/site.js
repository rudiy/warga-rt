/* Situs promosi Sistem RT Digital. Tidak memuat pustaka eksternal. */

// ==== KONTAK PEMESANAN ============================================================
// nomor: angka saja, awali dengan 62, tanpa tanda +, tanpa spasi.
// Ganti di sini bila nomor WhatsApp berubah — semua tombol di halaman ikut berubah.
// pesan: teks yang otomatis terisi saat tombol WhatsApp ditekan.
var WA = {
  nomor: '6281225138944',
  pesan: 'Halo, saya pengurus RT/RW dan ingin memesan Sistem RT Digital.\n'
    + 'Lingkungan saya: RW ______, jumlah RT ______.\n'
    + 'Boleh dikirim contoh tampilan dan paket langganannya?'
};
// ====================================================================================

(function () {
  var angka = String(WA.nomor || '').replace(/[^0-9]/g, '');
  var siap = angka.length >= 10;
  var tautan = 'https://wa.me/' + angka + '?text=' + encodeURIComponent(WA.pesan);

  document.querySelectorAll('[data-wa]').forEach(function (a) {
    if (siap) {
      a.setAttribute('href', tautan);
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener');
    } else {
      // tanpa nomor, tombol tetap menggulir ke bagian cara pesan supaya tidak ada tautan mati
      console.warn('site.js: WA.nomor belum diisi, jadi tombol WhatsApp belum mengarah ke mana-mana.');
    }
  });

  var tahun = document.getElementById('tahun');
  if (tahun) tahun.textContent = String(new Date().getFullYear());

  var burger = document.getElementById('burger');
  var menu = document.getElementById('menu');
  if (burger && menu) {
    burger.addEventListener('click', function () {
      var buka = menu.classList.toggle('buka');
      burger.setAttribute('aria-expanded', buka ? 'true' : 'false');
    });
    menu.addEventListener('click', function (e) {
      if (e.target.tagName === 'A') {
        menu.classList.remove('buka');
        burger.setAttribute('aria-expanded', 'false');
      }
    });
  }

  var hay = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var perlu = !hay && 'IntersectionObserver' in window;
  var tunggu = document.querySelectorAll('.kisi > *, .bidik figure, .kartu-masalah, .langkah li');
  if (perlu && tunggu.length) {
    var pengamat = new IntersectionObserver(function (daftar) {
      daftar.forEach(function (m) {
        if (!m.isIntersecting) return;
        m.target.classList.add('kelihatan');
        pengamat.unobserve(m.target);
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: .06 });
    tunggu.forEach(function (el) { pengamat.observe(el); });
  } else {
    tunggu.forEach(function (el) { el.classList.add('kelihatan'); });
  }
})();
