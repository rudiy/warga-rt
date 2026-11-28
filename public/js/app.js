// Utilitas bersama antar halaman
document.addEventListener('DOMContentLoaded', () => {
  // Auto-dismiss alert setelah 4 detik
  document.querySelectorAll('.alert-dismissible').forEach(el => {
    setTimeout(() => el.classList.remove('show'), 4000);
  });

  // Konfirmasi hapus: <button data-confirm="pesan">
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-confirm]');
    if (el && !confirm(el.dataset.confirm)) e.preventDefault();
  });
});
