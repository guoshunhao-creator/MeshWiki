#!/usr/bin/env bash
# 在 Mac 上执行：把发布包传到 VPS 并安装（VPS 上需要 sudo，会提示输入密码）。
#   bash deploy/push.sh <ssh 目标> [--dir <安装目录>] [--host <域名>] [--http] [--copy-config] [--skip-extension] [发布包路径]
# - ssh 目标：如 hgs@100.106.131.74 或 ~/.ssh/config 里的别名
# - --dir：把程序、配置、数据、备份、上传的发布包全部放在 VPS 的这个目录下（如 /srv/meshwiki）；
#   不给时用系统标准位置（/opt、/etc、/var/lib）。首次安装后记在 VPS 上，之后不用再给
# - --host：对外域名；缺省按 VPS 公网 IP 用 <IP>.sslip.io（自动解析到该 IP，可申请正式 HTTPS 证书）。首次安装后记在 VPS 上，之后不用再给
# - --http：不用 HTTPS，直接用 http://<VPS 公网 IP>（release.sh 的 --url 也要写这个地址；MeshChat 语音输入不可用）
# - --copy-config：把本机的 meshwiki.config.json（含 AI 密钥）与 meshwiki.models.json（按套餐的模型组合，有才传）传到 VPS 的配置目录（VPS 上已有时不覆盖）
# - --skip-extension：不上传测试版扩展安装包（较大），服务器上沿用已有的那个
# - 发布包：缺省为 ~/meshwiki-releases 里最新的
# 用 rsync 上传：显示进度，中断后重新执行会接着传；同一次执行只输入一次 ssh 密码
set -euo pipefail
cd "$(dirname "$0")/.."

TARGET="${1:-}"
[ -n "$TARGET" ] && [[ "$TARGET" != --* ]] || { sed -n '2,13p' "$0"; exit 2; }
shift
ARGS=()
PKG=""
COPY_CONFIG=0
SKIP_EXT=0
while [ $# -gt 0 ]; do
  case "$1" in
    --host) ARGS+=(--host "$2"); shift 2 ;;
    --dir) ARGS+=(--dir "$2"); shift 2 ;;
    --http) ARGS+=(--http); shift ;;
    --copy-config) COPY_CONFIG=1; shift ;;
    --skip-extension) SKIP_EXT=1; shift ;;
    *) PKG="$1"; shift ;;
  esac
done
[ -n "$PKG" ] || PKG=$(ls -t "$HOME"/meshwiki-releases/meshwiki-*.tar.gz 2>/dev/null | head -1 || true)
[ -f "$PKG" ] || { echo "找不到发布包。先执行：bash deploy/release.sh --url https://…"; exit 1; }

T0=$(date +%s)
REMOTE=/tmp/meshwiki-deploy
# 复用同一个 ssh 连接：整个过程只输入一次密码
SOCK="/tmp/mw-ssh-$$"
SSH=(ssh -o ControlMaster=auto -o "ControlPath=$SOCK" -o ControlPersist=600)
trap '"${SSH[@]}" -O exit "$TARGET" 2>/dev/null; true' EXIT
"${SSH[@]}" "$TARGET" "mkdir -p $REMOTE"

FILES=("$PKG" deploy/install.sh)
EXT="${PKG%.tar.gz}-extension.zip"
if [ "$SKIP_EXT" = 0 ] && [ -f "$EXT" ]; then
  FILES+=("$EXT")
  ARGS+=(--extension "$REMOTE/$(basename "$EXT")")
elif [ "$SKIP_EXT" = 0 ]; then
  echo "（没有找到扩展安装包 $(basename "$EXT")，服务器上沿用已有的）"
fi
if [ "$COPY_CONFIG" = 1 ]; then
  [ -f meshwiki.config.json ] || { echo "本机没有 meshwiki.config.json"; exit 1; }
  FILES+=(meshwiki.config.json)
  ARGS+=(--config "$REMOTE/meshwiki.config.json")
  if [ -f meshwiki.models.json ]; then
    FILES+=(meshwiki.models.json)
    ARGS+=(--models "$REMOTE/meshwiki.models.json")
  fi
fi
TOTAL=$(du -ch "${FILES[@]}" | tail -1 | cut -f1 | tr -d ' ')
echo "==> 上传到 ${TARGET}（共 ${TOTAL}；中断后重新执行会接着传）"
rsync -e "${SSH[*]}" --partial --progress "${FILES[@]}" "$TARGET:$REMOTE/"
echo "==> 上传完成（$(( $(date +%s) - T0 )) 秒），开始安装"
LOG=$(mktemp)
"${SSH[@]}" -t "$TARGET" "sudo bash $REMOTE/install.sh $REMOTE/$(basename "$PKG") ${ARGS[*]:-}; rm -f $REMOTE/meshwiki.config.json $REMOTE/meshwiki.models.json $REMOTE/*-extension.zip" | tee "$LOG"
URL=$(grep -o 'MESHWIKI_URL=[^[:space:]]*' "$LOG" | tail -1 | cut -d= -f2- || true)
rm -f "$LOG"
if [ -n "$URL" ]; then
  echo
  echo "==> 从本机（公网另一端）检查 $URL"
  bash deploy/verify.sh "$URL" || true
fi
echo
echo "上传 + 安装 + 检查共用时 $(( $(date +%s) - T0 )) 秒"
