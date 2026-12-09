---
title: "From Laragon to DDEV: Push-to-Deploy a Laravel Site to Shared Hosting with GitHub Actions"
description: "How I moved my Laravel development from Windows and Laragon to Ubuntu with DDEV, then set up push-to-deploy with GitHub Actions to a cPanel shared hosting, including every error I hit along the way."
publishedAt: 2026-12-08
tags: ["laravel", "ddev", "github-actions", "deployment", "ubuntu", "cpanel", "documentation" ]
lang: "en"
category: "Documenter"
cover: "/images/blog/deploy_workflow.png"
draft: false
---

My company website, [rovansolution.com](https://rovansolution.com), now updates itself every time I run `git push`. No more zipping files and uploading them by hand. Getting there took a few detours, so here is the whole path, including the mistakes, in case it saves you some time.

## The goal

- Develop on **Ubuntu 26.04** instead of Windows with Laragon.
- Keep the code in a **private GitHub repository**.
- Deploy to a **cPanel shared hosting** (Rumahweb) automatically on every push to `main`.

The flow looks like this:

```
DDEV (local) -> git push -> GitHub Actions -> build -> tar over SSH -> hosting -> artisan migrate
```

## 1. Local development: DDEV instead of Laragon

I already run Docker on this machine for other projects, so [DDEV](https://ddev.com) was a natural Laragon replacement:

- each project gets its own isolated environment and HTTPS URL (`project.ddev.site`);
- I can pin the **same PHP and database version as production**;
- `ddev composer`, `ddev artisan` and `ddev npm` mean nothing is installed on the host.

```bash
ddev config --project-type=laravel --docroot=public \
  --php-version=8.3 --database=mariadb:10.11 --nodejs-version=22
ddev start
ddev composer install
ddev artisan key:generate
ddev launch
```

**First gotcha:** a fresh Laravel `.env.example` defaults to SQLite and `SESSION_DRIVER=database`, so the first page load failed with `Database file ... does not exist`. Since production runs MySQL/MariaDB, I switched the local `.env` to match: `DB_CONNECTION=mariadb`, `DB_HOST=db` (the DDEV container name, not `127.0.0.1`), then `ddev artisan migrate`.

## 2. GitHub over SSH

After reinstalling the OS I had no SSH key, and `git clone` answered `Permission denied (publickey)`. Two things were wrong:

1. The remote URL must contain your **GitHub username**, not your email: `git@github.com:USERNAME/repo.git`.
2. I needed a new key: `ssh-keygen -t ed25519`, add the `.pub` file under *GitHub → Settings → SSH keys*, then test with `ssh -T git@github.com`.

## 3. Preparing the hosting (one time)

- Set the domain to **PHP 8.3** in cPanel and enable the usual extensions (`pdo_mysql`, `mbstring`, `intl`, and so on).
- Create a MySQL database and user.
- Put the Laravel app **outside** `public_html` (for example `~/rovansolution`) and point the domain's **document root to `rovansolution/public`**.
- Create the production `.env` **directly on the server**. It never goes through Git.

## 4. A dedicated deploy key and GitHub secrets

I generated a separate SSH key only for deployment, added its public half to the server's `authorized_keys`, and stored the private half in GitHub as a secret, together with the host, port, user and deploy path (`SSH_PRIVATE_KEY`, `SSH_KNOWN_HOSTS`, `SSH_HOST`, `SSH_PORT`, `SSH_USER`, `DEPLOY_PATH`). The PHP CLI path goes in an Actions *variable* (`PHP_BIN`).

## 5. The workflow

The important decision: **build in CI, not on the server.** Shared hosting has little RAM and I/O, so `composer install` and `npm run build` run on GitHub's runner, and the server only receives finished files.

The steps are: checkout, `composer install --no-dev`, `npm ci && npm run build`, assemble a package without secrets and dev files, upload it, then run migrations and cache commands over SSH. A simplified version of the last part:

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

- name: Upload (tar over SSH)
  run: |
    tar czf - -C "$RUNNER_TEMP/pkg" . | \
      ssh -i ~/.ssh/deploy_key -p "$SSH_PORT" "$SSH_USER@$SSH_HOST" \
      "cd '$DEPLOY_PATH' && rm -rf vendor public/build bootstrap/cache/*.php && tar xzf - -C '$DEPLOY_PATH'"

- name: Migrate and cache
  run: |
    ssh -i ~/.ssh/deploy_key -p "$SSH_PORT" "$SSH_USER@$SSH_HOST" \
      "cd '$DEPLOY_PATH' && $PHP_BIN artisan migrate --force && $PHP_BIN artisan optimize"
```

Two details worth copying: `.env` and `storage/` are excluded so deployments never overwrite production secrets or user uploads, and `public/.htaccess` is excluded because cPanel may write PHP-version rules into it.

## 6. Errors I hit, and what fixed them

| Error | Real cause | Fix |
|---|---|---|
| `Bad port '-l'` | The `SSH_PORT` secret was empty, so `-p` swallowed the next argument | Create the secret (and give it a default in the workflow) |
| `rsync: command not found` | rsync was missing **on the server**, even though SSH worked | Upload with `tar` over SSH instead |
| The log kept showing the old rsync step | I kept pressing **Re-run jobs**, which reuses the workflow file from the *old commit* | Push a new commit, or use *Run workflow* |
| `ea-php56\r: command not found` | The `PHP_BIN` variable contained the output of several commands | It must be one single line, e.g. `/opt/cpanel/ea-php83/root/usr/bin/php` |

That second row fooled me for a while: the message came from the server's shell, which actually proved that SSH, the key and the port were all fine. It was not a Cloudflare or DNS problem, as I first suspected.

The yellow "Node.js 20 is deprecated" annotation in the Actions page is just a warning and can be ignored.

## Lessons learned

- **Read where an error message comes from.** "command not found" printed by the remote shell means the connection worked.
- **Re-run does not pick up your new workflow file.** Always trigger a fresh run.
- Match **PHP and database versions** between DDEV, CI and the hosting.
- Use a **dedicated deploy key**, keep the repository **private**, and never commit `.env`.
- Back up the database before releasing migrations that drop or change columns, because `migrate --force` runs on every deploy.

## What's next

The site is live and deploys itself. Next I want to connect it to an automation stack (n8n with a local LLM) to help draft and publish blog content, and I will write about that once it works.
