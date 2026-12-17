#!/usr/bin/env bash
# 每日备份（install.sh 安装的 cron 在 04:30 以 root 执行）：短暂停服务，打包数据目录，保留最近 14 份。
# 恢复：sudo systemctl stop meshwiki && sudo tar -xzf <备份> -C <数据所在目录> && sudo systemctl start meshwiki
# 位置取自 /etc/default/meshwiki（install.sh 写入；缺省 /var/lib/meshwiki）
set -euo pipefail
VAR=/var/lib/meshwiki
[ -f /etc/default/meshwiki ] && VAR=$(sed -n 's/^VAR=//p' /etc/default/meshwiki)
OUT="$VAR/backups/data-$(date +%Y%m%d-%H%M%S).tar.gz"
systemctl stop meshwiki
trap 'systemctl start meshwiki' EXIT
tar -czf "$OUT" -C "$VAR" data
chown meshwiki:meshwiki "$OUT"
chmod 600 "$OUT"
ls -1t "$VAR"/backups/data-*.tar.gz | tail -n +15 | xargs -r rm -f
echo "$(date '+%F %T') 备份完成：${OUT}（$(du -h "$OUT" | cut -f1)）"
