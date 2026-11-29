#!/usr/bin/env bash
# Buat instance Aplikasi Warga baru (satu pelanggan RW = satu folder + database + port).
# Jalankan di server Ubuntu dari dalam folder salah satu instance yang sudah ada:
#   bash scripts/buat-instance.sh <kode> <port> [domain]
# Contoh:
#   bash scripts/buat-instance.sh rw-sejati 3002
#   bash scripts/buat-instance.sh grahana 3003 warga.harapanrudijaya.my.id
set -euo pipefail

KODE="${1:?Pakai: buat-instance.sh <kode-instans> <port> [domain]}"
PORT="${2:?Pakai: buat-instance.sh <kode-instans> <port> [domain]}"
DOMAIN="${3:-warga.harapanrudijaya.my.id}"
[[ "$KODE" =~ ^[a-z0-9-]{2,30}$ ]] || { echo "Kode harus huruf kecil/angka/strip (contoh: rw-sejati)"; exit 1; }
[[ "$PORT" =~ ^[0-9]{4}$ ]] || { echo "Port harus 4 angka (contoh: 3002)"; exit 1; }

BASE="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="$(dirname "$BASE")"
TUJUAN="$ROOT/warga-$KODE"
NAMA="warga-$KODE"
APP_URL="https://$KODE.$DOMAIN"
[ ! -e "$TUJUAN" ] || { echo "Folder $TUJUAN sudah ada — batal."; exit 1; }

echo "[1/5] Clone kode dari $BASE ..."
git clone --quiet "$BASE" "$TUJUAN"
cd "$TUJUAN"

echo "[2/5] Buat .env khusus instance ini ..."
if [ -f "$BASE/.env" ]; then cp "$BASE/.env" .env; else cp .env.example .env; fi
set_key() {
  local k="$1" v="$2"
  if grep -q "^#\?${k}=" .env; then sed -i "s|^#\?${k}=.*|${k}=${v}|" .env; else echo "${k}=${v}" >> .env; fi
}
SUPASS="$(openssl rand -base64 12)"
set_key PORT "$PORT"
set_key SESSION_SECRET "$(openssl rand -hex 32)"
set_key APP_URL "$APP_URL"
set_key SUPERADMIN_USERNAME superadmin
set_key SUPERADMIN_PASSWORD "$SUPASS"
set_key SEED_DUMMY 0

echo "[3/5] npm install (bisa beberapa menit, kompilasi better-sqlite3) ..."
npm install --no-audit --no-fund

echo "[4/5] Start dengan pm2 sebagai $NAMA ..."
pm2 delete "$NAMA" 2>/dev/null || true
pm2 start server.js --name "$NAMA"
pm2 save

echo "[5/5] Selesai. Langkah berikutnya:"
cat <<EOF

  Instance baru : $TUJUAN
  Port          : $PORT
  URL           : $APP_URL  (butuh DNS + nginx di bawah)
  Superadmin    : username 'superadmin', password: $SUPASS
                  (catat sekarang, lalu ganti setelah login pertama)

  1) DNS: tambahkan record A/CNAME '$KODE.$DOMAIN' ke IP publik server Anda
     (di Cloudflare: Type A, Name '$KODE.warga', isi IPv4 server, proxy aktif).

  2) nginx — buat file /etc/nginx/sites-available/$NAMA berisi:

     server {
       listen 80;
       server_name $KODE.$DOMAIN;
       location / {
         proxy_pass http://127.0.0.1:$PORT;
         proxy_http_version 1.1;
         proxy_set_header Host \$host;
         proxy_set_header X-Forwarded-Proto \$scheme;
         proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
       }
     }

     lalu:
       sudo ln -s /etc/nginx/sites-available/$NAMA /etc/nginx/sites-enabled/
       sudo nginx -t && sudo systemctl reload nginx

  3) HTTPS: sudo certbot --nginx -d $KODE.$DOMAIN
     (atau pakai Cloudflare SSL lalu tambahkan FORCE_HTTPS=1 di .env instance ini)

  4) Backup harian instance ini (crontab -e):
     15 2 * * * cd $TUJUAN && /usr/bin/node scripts/backup.js >> backup/backup.log 2>&1

  5) Kelola langganan: buka $APP_URL/superadmin setelah login 'superadmin',
     set tanggal berakhir + catatan nama pelanggan. Admin RW tidak melihat menu ini.
EOF
