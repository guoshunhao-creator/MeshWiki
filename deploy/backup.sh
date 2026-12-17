#!/usr/bin/env bash
# 每日备份（install.sh 安装的 cron 在 04:30 以 root 执行），保留最近 14 份：
# - 数据目录（PGlite 数据库、secret.key、群文件等）：短暂停服务后打包 data-<时间>.tar.gz；
# - 使用 PostgreSQL 时（meshwiki.env 有 DATABASE_URL）另外导出 db-<时间>.sql.gz（pg_dump，不停服务）。
# 恢复数据目录：sudo systemctl stop meshwiki && sudo tar -xzf <备份> -C <数据所在目录> && sudo systemctl start meshwiki
# 恢复 PostgreSQL：gunzip -c <db 备份> | psql "<DATABASE_URL>"（导入空库）
# 位置取自 /etc/default/meshwiki（install.sh 写入；缺省 /var/lib/meshwiki）
set -euo pipefail
VAR=/var/lib/meshwiki
ETC=/etc/meshwiki
if [ -f /etc/default/meshwiki ]; then
  VAR=$(sed -n 's/^VAR=//p' /etc/default/meshwiki)
  ETC=$(sed -n 's/^ETC=//p' /etc/default/meshwiki)
fi
STAMP=$(date +%Y%m%d-%H%M%S)
DB_URL=$(sed -n 's/^DATABASE_URL=//p' "$ETC/meshwiki.env" 2>/dev/null | tail -1)
if [ -n "$DB_URL" ] && ! command -v pg_dump >/dev/null; then
  echo "$(date '+%F %T') 注意：使用 PostgreSQL 但没有 pg_dump，未备份数据库（sudo apt-get install postgresql-client）"
elif [ -n "$DB_URL" ]; then
  DUMP="$VAR/backups/db-$STAMP.sql.gz"
  pg_dump --no-owner --no-privileges "$DB_URL" | gzip >"$DUMP"
  chown meshwiki:meshwiki "$DUMP"
  chmod 600 "$DUMP"
  ls -1t "$VAR"/backups/db-*.sql.gz | tail -n +15 | xargs -r rm -f
  echo "$(date '+%F %T') 数据库备份完成：${DUMP}（$(du -h "$DUMP" | cut -f1)）"
fi
OUT="$VAR/backups/data-$STAMP.tar.gz"
systemctl stop meshwiki
trap 'systemctl start meshwiki' EXIT
tar -czf "$OUT" -C "$VAR" data
chown meshwiki:meshwiki "$OUT"
chmod 600 "$OUT"
ls -1t "$VAR"/backups/data-*.tar.gz | tail -n +15 | xargs -r rm -f
echo "$(date '+%F %T') 备份完成：${OUT}（$(du -h "$OUT" | cut -f1)）"
