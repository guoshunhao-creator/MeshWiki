#!/usr/bin/env bash
# 在 Mac 上执行（项目根目录）：把本机 meshwiki.config.json 的 ai 段与 server.admins 合并到 VPS 上已有的配置，
# 并上传 meshwiki.models.json（按套餐的模型组合）。VPS 上配置的其他部分（对外地址、监听端口等）保持不变。
#   bash deploy/sync-config.sh <ssh 目标>
# - 合并前在 VPS 上备份为 meshwiki.config.json.bak-<时间>；
# - 不重启服务：接着执行 push.sh 安装新版本时会重启；只改配置时在 VPS 上 sudo systemctl restart meshwiki。
# 需要 VPS 上的 sudo 密码。不会在终端打印任何密钥。
set -euo pipefail
cd "$(dirname "$0")/.."

TARGET="${1:-}"
[ -n "$TARGET" ] || { sed -n '2,7p' "$0"; exit 2; }
[ -f meshwiki.config.json ] || { echo "本机没有 meshwiki.config.json"; exit 1; }

REMOTE=/tmp/meshwiki-sync-config
SOCK="/tmp/mw-ssh-$$"
SSH=(ssh -o ControlMaster=auto -o "ControlPath=$SOCK" -o ControlPersist=600)
trap '"${SSH[@]}" -O exit "$TARGET" 2>/dev/null; true' EXIT

"${SSH[@]}" "$TARGET" "rm -rf $REMOTE && mkdir -m 700 -p $REMOTE"
FILES=(meshwiki.config.json)
[ -f meshwiki.models.json ] && FILES+=(meshwiki.models.json)
scp -q -o "ControlPath=$SOCK" "${FILES[@]}" "$TARGET:$REMOTE/"
echo "==> 已上传 ${FILES[*]}，在 VPS 上合并（会提示输入 sudo 密码）"

# VPS 上执行的合并步骤（用 VPS 上安装的 node；配置目录取自 /etc/default/meshwiki）
REMOTE_SCRIPT=$(cat <<'EOS'
set -euo pipefail
SRC=/tmp/meshwiki-sync-config
ETC=/etc/meshwiki
[ -f /etc/default/meshwiki ] && . /etc/default/meshwiki
ETC="${ETC:-/etc/meshwiki}"
CONF="$ETC/meshwiki.config.json"
[ -f "$CONF" ] || { echo "VPS 上没有 $CONF，请改用 push.sh --copy-config"; exit 1; }
SVC=meshwiki
NODE=$(command -v node || true)
[ -n "$NODE" ] || { echo "VPS 上找不到 node"; exit 1; }
STAMP=$(date +%Y%m%d-%H%M%S)
cp -p "$CONF" "$CONF.bak-$STAMP"
"$NODE" -e '
const fs = require("fs");
const [conf, mac] = process.argv.slice(1);
const vps = JSON.parse(fs.readFileSync(conf, "utf8"));
const src = JSON.parse(fs.readFileSync(mac, "utf8"));
if (src.ai) vps.ai = src.ai;
if (src.server && src.server.admins) vps.server = { ...(vps.server || {}), admins: src.server.admins };
fs.writeFileSync(conf, JSON.stringify(vps, null, 2) + "\n");
const models = (vps.ai && vps.ai.models || []).map((m) => m.id).join(", ");
console.log("已合并 ai 段（模型：" + models + "）与 server.admins");
' "$CONF" "$SRC/meshwiki.config.json"
chown root:"$SVC" "$CONF" && chmod 640 "$CONF"
echo "备份：$CONF.bak-$STAMP"
if [ -f "$SRC/meshwiki.models.json" ]; then
  [ -f "$ETC/meshwiki.models.json" ] && cp -p "$ETC/meshwiki.models.json" "$ETC/meshwiki.models.json.bak-$STAMP"
  install -m 640 -o root -g "$SVC" "$SRC/meshwiki.models.json" "$ETC/meshwiki.models.json"
  echo "已更新 $ETC/meshwiki.models.json"
fi
rm -rf "$SRC"
EOS
)
"${SSH[@]}" -t "$TARGET" "sudo bash -c $(printf '%q' "$REMOTE_SCRIPT")"
echo "==> 完成。接着执行 push.sh 安装新版本（会重启服务并使配置生效）"
