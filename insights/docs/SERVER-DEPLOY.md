# Server update — step by step

Run each block, wait for the prompt to come back, check the result, then go to the next block.
Never use `pm2 restart all` — it restarts every app on the server, not just Insights.

## 1. Look before you start

```bash
pm2 ls            # note the exact Insights names (e.g. insights-web, insights-worker)
free -h           # memory
swapon --show     # empty = no swap yet
df -h /           # free disk (need a few GB)
```

## 2. Add swap (once) — so the install/build is not killed for lack of memory

Skip if `swapon --show` already lists a swap file.

```bash
fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
free -h           # the Swap line should now show 4.0G
```

## 3. Back up the database

```bash
cd /var/www/gildana/insights
set -a && . ./.env && set +a
pg_dump "$DATABASE_URL" > ~/insights-backup-$(date +%F).sql && ls -lh ~/insights-backup-*.sql
```

## 4. Update the code — one command at a time

```bash
cd /var/www/gildana/insights
git pull
```
```bash
npm ci
```
Takes a few minutes. Warnings (`npm warn deprecated …`) are fine. If it ends with `Killed`, the swap is missing — go back to step 2.

```bash
npx prisma migrate deploy
```
Should end with "All migrations have been successfully applied".

```bash
npm run build
```
Should end with the list of pages (routes). If you see "Failed to compile", stop and send the last 40 lines.

## 5. Restart Insights only

```bash
pm2 restart insights-web insights-worker --update-env     # use the names from step 1
pm2 ls                                                     # both "online"
pm2 logs insights-web --lines 30 --nostream                # no red errors
```

Open the app: Overview, Customers, Revenue, Programmatic should load; on a phone there is now a ☰ Menu button.

## If something goes wrong

- **Other apps went offline during the build:** the server ran out of memory. Wait for the build to finish (or Ctrl+C it), then `pm2 ls` and `pm2 restart <that-app>`. Add swap (step 2) before trying again.
- **Insights won't start after the restart:** `pm2 logs insights-web --lines 50 --nostream` and send the output.
- **Go back to the previous version:**
  ```bash
  cd /var/www/gildana/insights
  git log --oneline -5                    # pick the commit before the update
  git checkout <commit> && npm ci && npm run build
  pm2 restart insights-web insights-worker --update-env
  ```
  The database changes only add tables and columns, so the old version runs on the updated database.

---

## Later (optional) — scale services: ClickHouse, Redis, Grafana

Only after the update above runs well, and with at least ~2 GB of free memory.

```bash
docker --version || curl -fsSL https://get.docker.com | sh
cd /var/www/gildana/insights
cp infra/.env.infra.example infra/.env.infra
openssl rand -hex 24      # run 3 times; put the values in the file below
nano infra/.env.infra     # CLICKHOUSE_PASSWORD, REDIS_PASSWORD, GRAFANA_PASSWORD, GRAFANA_ROOT_URL
docker compose -f docker-compose.infra.yml --env-file infra/.env.infra up -d
docker compose -f docker-compose.infra.yml ps
curl -s http://127.0.0.1:8123/ping        # → Ok.
```

Add to `/var/www/gildana/insights/.env` (your passwords):
```
CLICKHOUSE_URL=http://insights:<CLICKHOUSE_PASSWORD>@127.0.0.1:8123/insights
REDIS_URL=redis://:<REDIS_PASSWORD>@127.0.0.1:6379
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
```
```bash
pm2 restart insights-web insights-worker --update-env
set -a && . ./.env && set +a && npm run events:backfill     # copies past website data to ClickHouse
```
Admin → Health should then show "ClickHouse", "Redis / BullMQ" and the telemetry endpoint.
To switch them off again: remove those 3 lines from `.env` and restart Insights.
