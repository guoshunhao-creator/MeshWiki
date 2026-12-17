#!/usr/bin/env bash
# 在 VPS 上执行：用已上传的最新发布包重新安装（不用从 Mac 再传一次），适用于安装时因内存不足被强杀、已自动回退的情况。
#   sudo bash deploy/reinstall.sh [--add-swap]
# - --add-swap：再加 1GB 交换文件 /swapfile（写入 /etc/fstab，重启后仍有效）；小内存 VPS 启动新版本时不易被系统强杀
# - 先等系统自动更新（apt）结束再安装，避免两者同时占内存
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "请用 sudo 执行"; exit 1; }

ADD_SWAP=0
[ "${1:-}" = "--add-swap" ] && ADD_SWAP=1

UPLOAD=/var/lib/meshwiki/upload
[ -f /etc/default/meshwiki ] && . /etc/default/meshwiki
[ -n "${VAR:-}" ] && UPLOAD="$VAR/upload"
PKG=$(ls -t "$UPLOAD"/meshwiki-*.tar.gz 2>/dev/null | head -1 || true)
[ -f "$PKG" ] || { echo "在 $UPLOAD 里找不到发布包"; exit 1; }
echo "==> 发布包：$(basename "$PKG")"

if [ "$ADD_SWAP" = 1 ]; then
  if [ -f /swapfile ]; then
    echo "==> /swapfile 已存在，跳过"
  else
    echo "==> 新建 1GB 交换文件 /swapfile"
    fallocate -l 1G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=1024 status=none
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
    swapon /swapfile
    grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
  fi
fi

echo "==> 等系统自动更新（apt）结束"
for i in $(seq 1 120); do
  pgrep -f 'apt.systemd.daily|unattended-upgrade|apt-get|apt-check' >/dev/null || break
  [ "$i" = 1 ] && echo "   正在进行，最多等 10 分钟…"
  sleep 5
done

echo "==> 当前内存："
free -m

# 用发布包自带的安装脚本（与包的版本一致）
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
tar -xzOf "$PKG" ./deploy/install.sh >"$TMP/install.sh"
bash "$TMP/install.sh" "$PKG"
