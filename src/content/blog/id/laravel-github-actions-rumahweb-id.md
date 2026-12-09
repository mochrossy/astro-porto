---
title: "Dari Laragon ke DDEV: Deploy Otomatis Situs Laravel ke Shared Hosting dengan GitHub Actions"
description: "Cerita memindahkan pengembangan Laravel dari Windows dan Laragon ke Ubuntu dengan DDEV, lalu membuat deploy otomatis lewat GitHub Actions ke shared hosting cPanel, lengkap dengan semua error yang saya temui."
publishedAt: 2026-12-08
tags: ["laravel", "ddev", "github-actions", "deployment", "ubuntu", "cpanel"]
category: "Documenter"
cover: "/images/blog/deploy_workflow.png"
draft: false
---

Website perusahaan saya, [rovansolution.com](https://rovansolution.com), sekarang ter-update sendiri setiap kali saya menjalankan `git push`. Tidak perlu lagi mengompres file dan mengunggahnya manual. Jalan menuju ke sana ternyata berliku, jadi saya tulis seluruh prosesnya, termasuk kesalahan saya, semoga menghemat waktu Anda.

## Tujuan

- Mengembangkan di **Ubuntu 26.04**, bukan lagi Windows dengan Laragon.
- Menyimpan kode di **repositori GitHub private**.
- Deploy otomatis ke **shared hosting cPanel** (Rumahweb) setiap push ke `main`.

Alurnya seperti ini:

```
DDEV (lokal) -> git push -> GitHub Actions -> build -> tar lewat SSH -> hosting -> artisan migrate
```

## 1. Pengembangan lokal: DDEV sebagai pengganti Laragon

Di PC ini Docker sudah terpasang untuk proyek lain, jadi [DDEV](https://ddev.com) cocok menggantikan Laragon:

- tiap proyek punya lingkungan terpisah dan URL HTTPS sendiri (`proyek.ddev.site`);
- versi PHP dan database bisa **disamakan dengan production**;
- `ddev composer`, `ddev artisan`, dan `ddev npm` membuat host tetap bersih.

```bash
ddev config --project-type=laravel --docroot=public \
  --php-version=8.3 --database=mariadb:10.11 --nodejs-version=22
ddev start
ddev composer install
ddev artisan key:generate
ddev launch
```

**Jebakan pertama:** `.env.example` Laravel yang baru memakai SQLite dan `SESSION_DRIVER=database`, sehingga halaman pertama langsung error `Database file ... does not exist`. Karena production memakai MySQL/MariaDB, saya samakan `.env` lokal: `DB_CONNECTION=mariadb`, `DB_HOST=db` (nama container DDEV, bukan `127.0.0.1`), lalu `ddev artisan migrate`.

## 2. GitHub lewat SSH

Setelah install ulang OS, saya belum punya kunci SSH dan `git clone` menjawab `Permission denied (publickey)`. Ada dua masalah:

1. Alamat repo harus memakai **username GitHub**, bukan email: `git@github.com:USERNAME/repo.git`.
2. Saya perlu kunci baru: `ssh-keygen -t ed25519`, daftarkan file `.pub` di *GitHub → Settings → SSH keys*, lalu tes dengan `ssh -T git@github.com`.

## 3. Menyiapkan hosting (sekali saja)

- Atur domain ke **PHP 8.3** di cPanel dan aktifkan ekstensi yang umum (`pdo_mysql`, `mbstring`, `intl`, dan lainnya).
- Buat database MySQL dan user-nya.
- Letakkan aplikasi Laravel **di luar** `public_html` (misalnya `~/rovansolution`) dan arahkan **document root domain ke `rovansolution/public`**.
- Buat `.env` produksi **langsung di server**. File ini tidak pernah lewat Git.

## 4. Kunci deploy khusus dan secrets GitHub

Saya membuat kunci SSH terpisah hanya untuk deploy, menaruh bagian publiknya di `authorized_keys` server, dan menyimpan bagian privatnya di GitHub sebagai secret, bersama host, port, user, dan lokasi deploy (`SSH_PRIVATE_KEY`, `SSH_KNOWN_HOSTS`, `SSH_HOST`, `SSH_PORT`, `SSH_USER`, `DEPLOY_PATH`). Lokasi PHP CLI disimpan sebagai *variable* Actions (`PHP_BIN`).

## 5. Workflow-nya

Keputusan terpenting: **build di CI, bukan di server.** Shared hosting punya RAM dan I/O terbatas, jadi `composer install` dan `npm run build` dijalankan di runner GitHub, dan server hanya menerima file jadi.

Langkahnya: checkout, `composer install --no-dev`, `npm ci && npm run build`, menyusun paket tanpa rahasia dan file dev, mengunggahnya, lalu menjalankan migrasi dan cache lewat SSH. Versi sederhana bagian akhirnya:

```yaml
- name: Build package
  run: |
    mkdir -p "$RUNNER_TEMP/pkg"
    rsync -a \
      --exclude='/.git/' --exclude='/.github/' --exclude='/.ddev/' \
      --exclude='/node_modules/' --exclude='/tests/' \
      --exclude='/.env' --exclude='/storage/' \
      --exclude='/public/storage' --exclude='/public/.htaccess' \
      ./ "$RUNNER_TEMP/pkg/"

- name: Upload (tar lewat SSH)
  run: |
    tar czf - -C "$RUNNER_TEMP/pkg" . | \
      ssh -i ~/.ssh/deploy_key -p "$SSH_PORT" "$SSH_USER@$SSH_HOST" \
      "cd '$DEPLOY_PATH' && rm -rf vendor public/build bootstrap/cache/*.php && tar xzf - -C '$DEPLOY_PATH'"

- name: Migrasi dan cache
  run: |
    ssh -i ~/.ssh/deploy_key -p "$SSH_PORT" "$SSH_USER@$SSH_HOST" \
      "cd '$DEPLOY_PATH' && $PHP_BIN artisan migrate --force && $PHP_BIN artisan optimize"
```

Dua detail yang layak ditiru: `.env` dan `storage/` dikecualikan agar deploy tidak menimpa rahasia produksi dan file unggahan, serta `public/.htaccess` dikecualikan karena cPanel bisa menulis aturan versi PHP ke dalamnya.

## 6. Error yang saya temui dan penyelesaiannya

| Error | Penyebab sebenarnya | Solusi |
|---|---|---|
| `Bad port '-l'` | Secret `SSH_PORT` kosong, sehingga `-p` menelan argumen berikutnya | Buat secret-nya (dan beri nilai bawaan di workflow) |
| `rsync: command not found` | rsync tidak ada **di server**, padahal SSH sudah berhasil | Upload memakai `tar` lewat SSH |
| Log terus menampilkan langkah rsync lama | Saya terus menekan **Re-run jobs**, yang memakai file workflow dari *commit lama* | Push commit baru, atau pakai *Run workflow* |
| `ea-php56\r: command not found` | Variabel `PHP_BIN` berisi keluaran beberapa perintah sekaligus | Harus satu baris saja, misalnya `/opt/cpanel/ea-php83/root/usr/bin/php` |

Baris kedua sempat mengecoh saya cukup lama: pesan itu ditulis oleh shell di server, yang justru membuktikan SSH, kunci, dan port sudah benar. Jadi bukan masalah Cloudflare atau DNS seperti dugaan awal saya.

Anotasi kuning "Node.js 20 is deprecated" di halaman Actions hanya peringatan dan boleh diabaikan.

## Pelajaran

- **Perhatikan asal pesan error.** "command not found" yang dicetak shell remote berarti koneksinya sudah berhasil.
- **Re-run tidak memakai file workflow terbaru.** Selalu picu run baru.
- Samakan **versi PHP dan database** di DDEV, CI, dan hosting.
- Pakai **kunci deploy khusus**, jaga repo tetap **private**, dan jangan pernah commit `.env`.
- Backup database sebelum merilis migrasi yang menghapus atau mengubah kolom, karena `migrate --force` berjalan di setiap deploy.

## Selanjutnya

Situs sudah tayang dan ter-deploy otomatis. Berikutnya saya ingin menyambungkannya ke stack otomasi (n8n dengan LLM lokal) untuk membantu menyusun dan menerbitkan konten blog, dan akan saya tulis setelah berhasil.
