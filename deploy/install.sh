#!/usr/bin/env bash
# 在 VPS 上以 root 执行（push.sh 会自动调用）：首次运行时准备环境，之后每次安装一个新版本。
#   sudo bash install.sh <发布包.tar.gz> [--dir <安装目录>] [--host <域名或 IP>] [--http] [--config <meshwiki.config.json>] [--models <meshwiki.models.json>]
#   --extension <zip>：测试版扩展安装包（不给时沿用服务器上已有的）
#   --http：不申请 HTTPS 证书，直接用 http://<IP>（MeshChat 语音输入不可用，见 docs/部署到VPS.md）
#   --postgres：在本机安装 PostgreSQL 并让服务器使用它（团队使用推荐；写入 meshwiki.env 的 DATABASE_URL）。
#              已有 PGlite 数据时不会自动迁移，按提示用 db-copy 复制
#   扩展安装包是“通用包”（占位地址）时，自动换成本机的对外地址（deploy/patch-extension.mjs）
#   sudo bash install.sh --rollback        回到上一个版本
# 支持 Ubuntu / Debian。可重复执行：已完成的准备步骤会跳过。
#
# 目录（不指定 --dir 时用系统的标准位置）：
#   程序   /opt/meshwiki/releases/<版本>（保留最近 3 个），/opt/meshwiki/current 指向当前版本
#   配置   /etc/meshwiki/meshwiki.env（运行参数：对外地址、管理令牌等）、meshwiki.config.json（系统配置：AI 模型等）
#   数据   /var/lib/meshwiki/data（数据库、密钥），/var/lib/meshwiki/backups（每日备份），/var/lib/meshwiki/upload（上传的发布包）
# 指定 --dir /srv/meshwiki 时全部放在该目录下：releases/ current shared/ config/ data/ backups/ upload/。
# 选择的位置记在 /etc/default/meshwiki，之后的更新、回退、备份自动沿用（不用再给 --dir）。
set -euo pipefail

LOCATION_FILE=/etc/default/meshwiki
SVC=meshwiki
PORT=8787
NODE_MAJOR=24

T0=$(date +%s)
step() { echo; echo "==> [$(( $(date +%s) - T0 ))s] $*"; }
die() { echo "错误：$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "请用 sudo 执行"

PKG=""
HOST_ARG=""
EXT_ARG=""
HTTP_ONLY=0
DIR_ARG=""
CONFIG_ARG=""
MODELS_ARG=""
ROLLBACK=0
POSTGRES=0
while [ $# -gt 0 ]; do
  case "$1" in
    --host) HOST_ARG="$2"; shift 2 ;;
    --config) CONFIG_ARG="$2"; shift 2 ;;
    --models) MODELS_ARG="$2"; shift 2 ;;
    --dir) DIR_ARG="${2%/}"; shift 2 ;;
    --rollback) ROLLBACK=1; shift ;;
    --http) HTTP_ONLY=1; shift ;;
    --postgres) POSTGRES=1; shift ;;
    --extension) EXT_ARG="$2"; shift 2 ;;
    *) PKG="$1"; shift ;;
  esac
done

# ---------------- 安装位置 ----------------
SAVED_ROOT=""
[ -f "$LOCATION_FILE" ] && SAVED_ROOT=$(sed -n 's/^ROOT=//p' "$LOCATION_FILE")
if [ -n "$DIR_ARG" ]; then
  [[ "$DIR_ARG" == /* ]] || die "--dir 需要绝对路径"
  if [ -f "$LOCATION_FILE" ] && [ "$SAVED_ROOT" != "$DIR_ARG" ]; then
    die "已经安装在 ${SAVED_ROOT:-系统标准位置}，不能直接换到 ${DIR_ARG}（要换位置：停服务后移动目录并修改 ${LOCATION_FILE}、systemd 服务与 Caddy 配置）"
  fi
  ROOT="$DIR_ARG"
else
  ROOT="$SAVED_ROOT"
fi
if [ -n "$ROOT" ]; then
  APP="$ROOT"; ETC="$ROOT/config"; VAR="$ROOT"
else
  APP=/opt/meshwiki; ETC=/etc/meshwiki; VAR=/var/lib/meshwiki
fi
UPLOAD="$VAR/upload"

wait_health() { # 等服务器就绪（最多 120 秒：小内存的 VPS 首次启动较慢）
  for _ in $(seq 1 120); do
    curl -fsS -o /dev/null "http://127.0.0.1:$PORT/health" 2>/dev/null && return 0
    sleep 1
  done
  return 1
}

switch_to() { # 切换到某个版本并重启
  ln -sfn "$1" "$APP/current"
  systemctl restart "$SVC"
}

if [ "$ROLLBACK" = 1 ]; then
  cur=$(readlink -f "$APP/current")
  prev=$(ls -1d "$APP"/releases/* | sort | grep -v "^$cur$" | tail -1 || true)
  [ -n "$prev" ] || die "没有可回退的版本"
  step "回退到 $(basename "$prev")"
  switch_to "$prev"
  wait_health && echo "已回退，服务正常" || die "回退后服务未就绪，查看日志：journalctl -u $SVC -n 100"
  exit 0
fi
[ -f "$PKG" ] || die "用法：sudo bash install.sh <发布包.tar.gz> [--host <域名>]"

# ---------------- 首次准备（已完成的跳过） ----------------
export DEBIAN_FRONTEND=noninteractive
APT_UPDATED=0
apt_install() {
  [ "$APT_UPDATED" = 1 ] || { apt-get update -qq; APT_UPDATED=1; }
  apt-get install -y -qq "$@" >/dev/null
}

step "检查基础工具"
for c in curl tar gpg openssl zip unzip; do command -v $c >/dev/null || apt_install curl tar gnupg openssl ca-certificates zip unzip; done

if ! node -v 2>/dev/null | grep -q "^v$NODE_MAJOR\."; then
  step "安装 Node.js ${NODE_MAJOR}（NodeSource）"
  curl -fsSL "https://deb.nodesource.com/setup_$NODE_MAJOR.x" | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
echo "Node $(node -v)"

PNPM_VERSION=$(tar -xzOf "$PKG" ./package.json | sed -n 's/.*"packageManager": *"pnpm@\([^"]*\)".*/\1/p')
if [ "$(pnpm -v 2>/dev/null || true)" != "$PNPM_VERSION" ]; then
  step "安装 pnpm $PNPM_VERSION"
  npm install -g --silent "pnpm@$PNPM_VERSION"
fi
echo "pnpm $(pnpm -v)"

if ! command -v caddy >/dev/null; then
  step "安装 Caddy（反向代理，自动申请 HTTPS 证书）"
  apt_install debian-keyring debian-archive-keyring apt-transport-https
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' >/etc/apt/sources.list.d/caddy-stable.list
  APT_UPDATED=0
  apt_install caddy
fi
echo "$(caddy version | cut -d' ' -f1)"

if ! id "$SVC" >/dev/null 2>&1; then
  step "创建系统用户 $SVC"
  useradd --system --home "$VAR" --create-home --shell /usr/sbin/nologin "$SVC"
fi
mkdir -p "$APP/releases" "$APP/shared" "$ETC" "$VAR/data" "$VAR/backups" "$UPLOAD"
chown -R "$SVC:$SVC" "$APP/releases" "$APP/shared" "$VAR/data" "$VAR/backups"
chown root:"$SVC" "$ETC"
chmod 750 "$ETC"
[ -n "$ROOT" ] && chown "$SVC:$SVC" "$ROOT"
# 先记下安装位置：即使下面的检查失败，修好后重新执行也会沿用（不必再给 --dir）
printf 'ROOT=%s\nAPP=%s\nETC=%s\nVAR=%s\n' "$ROOT" "$APP" "$ETC" "$VAR" >"$LOCATION_FILE"
if ! sudo -u "$SVC" test -x "$VAR/data"; then
  BLOCK=$(d="$VAR"; while [ "$d" != / ]; do d=$(dirname "$d"); sudo -u "$SVC" test -x "$d" || echo "$d"; done | tail -1)
  die "系统用户 $SVC 无法进入 ${VAR}：上级目录 ${BLOCK:-?} 不允许其他用户进入。
  执行 sudo chmod o+x ${BLOCK:-<上级目录>}（只允许进入，不能列出其中的文件）后重新执行同一条命令即可；
  或改用 /srv/meshwiki 这类目录（先删除 ${LOCATION_FILE}）"
fi
echo "安装位置：程序 ${APP}，配置 ${ETC}，数据 $VAR"

# 上传的发布包移到安装目录保存（保留最近 3 个），便于对照与重装
case "$PKG" in "$UPLOAD"/*) ;; *) mv -f "$PKG" "$UPLOAD/"; PKG="$UPLOAD/$(basename "$PKG")" ;; esac
ls -1t "$UPLOAD"/meshwiki-*.tar.gz 2>/dev/null | tail -n +4 | xargs -r rm -f

if [ ! -f "$ETC/meshwiki.env" ]; then
  step "生成运行参数 $ETC/meshwiki.env"
  HOST="$HOST_ARG"
  if [ -z "$HOST" ]; then
    IP=$(curl -4fsS --max-time 10 https://api.ipify.org || curl -4fsS --max-time 10 ifconfig.me) || die "无法获取公网 IP，请用 --host 指定"
    # HTTPS 需要域名才能申请正式证书：用 sslip.io（<IP>.sslip.io 固定解析到该 IP）；--http 时直接用 IP
    if [ "$HTTP_ONLY" = 1 ]; then HOST="$IP"; else HOST="${IP//./-}.sslip.io"; fi
  fi
  SCHEME=https
  [ "$HTTP_ONLY" = 1 ] && SCHEME=http
  cat >"$ETC/meshwiki.env" <<EOF
# MeshWiki 运行参数（systemd 读取；修改后：sudo systemctl restart ${SVC}）
# 对外地址：分享链接、登录 Cookie、扩展默认服务器都用它。改了要同时改 /etc/caddy/meshwiki.caddy，并重新打包扩展
PUBLIC_URL=${SCHEME}://$HOST
PUBLIC_HOST=$HOST
HOST=127.0.0.1
PORT=$PORT
DATA_DIR=$VAR/data
# 经本机 Caddy 反向代理：按访问者真实 IP 限流
TRUST_PROXY=proxy
# 管理令牌（开通套餐用：sudo meshwiki-set-plan <邮箱> pro 365）
ADMIN_TOKEN=$(openssl rand -hex 24)
BETA_ZIP=$APP/shared/meshwiki-beta.zip
NODE_ENV=production
# AI 密钥也可以写在这里（优先于 meshwiki.config.json）：
# LLM_API_KEY=
# ASR_API_KEY=
EOF
  chmod 640 "$ETC/meshwiki.env"
  chown root:"$SVC" "$ETC/meshwiki.env"
fi
PUBLIC_HOST=$(sed -n 's/^PUBLIC_HOST=//p' "$ETC/meshwiki.env")
PUBLIC_URL=$(sed -n 's/^PUBLIC_URL=//p' "$ETC/meshwiki.env")
SCHEME=${PUBLIC_URL%%://*}
[ "$HTTP_ONLY" = 0 ] || [ "$SCHEME" = http ] || echo "注意：已有对外地址 ${PUBLIC_URL}（HTTPS），忽略 --http（要更换请编辑 $ETC/meshwiki.env 后重新安装）"
# Caddy 的站点地址：http:// 开头时只监听 80 端口、不申请证书
if [ "$SCHEME" = http ]; then SITE="http://$PUBLIC_HOST"; else SITE="$PUBLIC_HOST"; fi
[ -z "$HOST_ARG" ] || [ "$HOST_ARG" = "$PUBLIC_HOST" ] || echo "注意：已有对外地址 ${PUBLIC_HOST}，忽略 --host ${HOST_ARG}（要更换请编辑 $ETC/meshwiki.env 与 /etc/caddy/meshwiki.caddy）"

if [ ! -f "$ETC/meshwiki.config.json" ]; then
  if [ -n "$CONFIG_ARG" ]; then
    step "安装系统配置（来自本机上传的 meshwiki.config.json）"
    install -m 640 -o root -g "$SVC" "$CONFIG_ARG" "$ETC/meshwiki.config.json"
  else
    step "生成系统配置 $ETC/meshwiki.config.json（来自示例；AI 未填密钥时用模拟回复）"
    tar -xzOf "$PKG" ./meshwiki.config.example.json >"$ETC/meshwiki.config.json"
    chmod 640 "$ETC/meshwiki.config.json"
    chown root:"$SVC" "$ETC/meshwiki.config.json"
  fi
elif [ -n "$CONFIG_ARG" ]; then
  echo "VPS 上已有 $ETC/meshwiki.config.json，未覆盖（要更新请直接编辑该文件后重启）"
fi
# 按套餐的模型组合（可选；没有时服务器按 ai.defaultModel 推出缺省组合，也可在管理后台“模型组合”里调整）
if [ -n "$MODELS_ARG" ] && [ ! -f "$ETC/meshwiki.models.json" ]; then
  step "安装模型组合（来自本机上传的 meshwiki.models.json）"
  install -m 640 -o root -g "$SVC" "$MODELS_ARG" "$ETC/meshwiki.models.json"
elif [ -n "$MODELS_ARG" ]; then
  echo "VPS 上已有 $ETC/meshwiki.models.json，未覆盖（要更新请直接编辑该文件后重启）"
fi

# PostgreSQL（--postgres；已配置 DATABASE_URL 的跳过）
if [ "$POSTGRES" = 1 ] && ! grep -q '^DATABASE_URL=' "$ETC/meshwiki.env"; then
  step "安装 PostgreSQL 并创建数据库 meshwiki"
  command -v psql >/dev/null || apt_install postgresql
  systemctl enable --now postgresql >/dev/null 2>&1
  PGPASS=$(openssl rand -hex 24)
  if sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname = 'meshwiki'" | grep -q 1; then
    sudo -u postgres psql -qc "ALTER ROLE meshwiki WITH LOGIN PASSWORD '$PGPASS'"
  else
    sudo -u postgres psql -qc "CREATE ROLE meshwiki WITH LOGIN PASSWORD '$PGPASS'"
  fi
  sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname = 'meshwiki'" | grep -q 1 || sudo -u postgres createdb -O meshwiki meshwiki
  printf '# PostgreSQL（install.sh --postgres 创建；只监听本机）\nDATABASE_URL=postgres://meshwiki:%s@127.0.0.1:5432/meshwiki\n' "$PGPASS" >>"$ETC/meshwiki.env"
  echo "已创建数据库 meshwiki（连接串写在 $ETC/meshwiki.env）"
  if [ -f "$VAR/data/PG_VERSION" ]; then
    echo "注意：数据目录里已有 PGlite 数据库。新版本启动后会使用空的 PostgreSQL；要保留原有数据，请先迁移："
    echo "  sudo systemctl stop $SVC"
    echo "  sudo -u $SVC bash -c 'set -a; . $ETC/meshwiki.env; cd $APP/current/apps/server && node --import tsx src/db-copy.ts --from $VAR/data'"
    echo "  sudo systemctl start $SVC"
  fi
fi

# systemd 服务
cat >/etc/systemd/system/$SVC.service <<EOF
[Unit]
Description=MeshWiki / MeshChat server
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
User=$SVC
Group=$SVC
EnvironmentFile=$ETC/meshwiki.env
WorkingDirectory=$APP/current/apps/server
ExecStart=/usr/bin/node --import tsx src/main.ts
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=$( [[ "$VAR" == /home/* || "$VAR" == /root/* ]] && echo read-only || echo true )
ReadWritePaths=$VAR/data $VAR/backups

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable "$SVC" >/dev/null 2>&1

# Caddy：本站配置单独放在 meshwiki.caddy；主配置是安装时的默认页则替换，否则只追加一行 import
cat >/etc/caddy/meshwiki.caddy <<EOF
# MeshWiki（install.sh 按 meshwiki.env 的 PUBLIC_URL 生成，每次安装会重新生成）
$SITE {
	@notsse not header Accept text/event-stream
	encode @notsse zstd gzip
	reverse_proxy 127.0.0.1:$PORT {
		# MeshChat 的实时推送（SSE）不缓冲
		flush_interval -1
	}
}
EOF
if ! grep -q 'import /etc/caddy/meshwiki.caddy' /etc/caddy/Caddyfile 2>/dev/null; then
  if [ -f /etc/caddy/Caddyfile ] && grep -q '^:80' /etc/caddy/Caddyfile && grep -q 'file_server' /etc/caddy/Caddyfile; then
    echo 'import /etc/caddy/meshwiki.caddy' >/etc/caddy/Caddyfile
  else
    [ -f /etc/caddy/Caddyfile ] && cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak.$(date +%s)"
    echo 'import /etc/caddy/meshwiki.caddy' >>/etc/caddy/Caddyfile
  fi
fi

# 每日备份（04:30，停服务约数秒）与开通套餐的命令
cat >/etc/cron.d/meshwiki-backup <<EOF
30 4 * * * root bash $APP/current/deploy/backup.sh >>/var/log/meshwiki-backup.log 2>&1
EOF
cat >/usr/local/bin/meshwiki-set-plan <<EOF
#!/bin/sh
# 开通套餐：sudo meshwiki-set-plan <邮箱|org:组织ID> <free|pro|ultra|max> [天数] [备注]
set -a; . $ETC/meshwiki.env; set +a
cd $APP/current/apps/server && exec node --import tsx src/set-plan.ts "\$@"
EOF
chmod 755 /usr/local/bin/meshwiki-set-plan
for cmd in grant-beans set-mesh-id; do
cat >/usr/local/bin/meshwiki-$cmd <<EOF
#!/bin/sh
# 运营：sudo meshwiki-grant-beans <邮箱> <豆数> [原因]；sudo meshwiki-set-mesh-id <邮箱> <编号>
set -a; . $ETC/meshwiki.env; set +a
cd $APP/current/apps/server && exec node --import tsx src/$cmd.ts "\$@"
EOF
chmod 755 /usr/local/bin/meshwiki-$cmd
done

# ---------------- 安装新版本 ----------------
VERSION=$(tar -xzOf "$PKG" ./VERSION)
DIR="$APP/releases/$VERSION"
BUILT_FOR=$(tar -xzOf "$PKG" ./BUILT_FOR_URL 2>/dev/null || true)
[ -z "$BUILT_FOR" ] || [ "$BUILT_FOR" = "$PUBLIC_URL" ] || echo "注意：发布包里的扩展是按 $BUILT_FOR 打包的，而本机对外地址是 ${PUBLIC_URL}。请用 --url $PUBLIC_URL 重新执行 release.sh"

step "解压版本 $VERSION"
rm -rf "$DIR"
mkdir -p "$DIR"
tar -xzf "$PKG" -C "$DIR"
ln -sfn "$ETC/meshwiki.config.json" "$DIR/meshwiki.config.json"
[ ! -f "$ETC/meshwiki.models.json" ] || ln -sfn "$ETC/meshwiki.models.json" "$DIR/meshwiki.models.json"
chown -R "$SVC:$SVC" "$DIR"

step "安装服务器运行依赖（只装服务器需要的包）"
sudo -u "$SVC" -H bash -c "cd '$DIR' && CI=1 pnpm install --frozen-lockfile --prod --filter '@meshwiki/server...' --reporter=append-only 2>&1 | tail -3"
# 会议听写“区分发言人”的声纹模型（约 28MB，存在服务用户的 ~/.cache/meshwiki/models；已有时跳过；下载失败不影响启动，只是不区分发言人）
sudo -u "$SVC" -H bash -c "cd '$DIR' && pnpm --filter @meshwiki/server fetch-speaker-model 2>&1 | tail -2" || echo "注意：声纹模型下载失败，会议听写暂不区分发言人（可稍后重新部署）"
# sherpa-onnx 的 Linux 版需要较新的 C++ 运行库（CXXABI_1.3.15，GCC 13 起）；Ubuntu 22.04 等自带的较旧
NODE_ADDON=$(ls -d "$DIR"/node_modules/.pnpm/sherpa-onnx-linux-*/node_modules/sherpa-onnx-linux-*/sherpa-onnx.node 2>/dev/null | head -1)
if [ -n "$NODE_ADDON" ] && ldd "$NODE_ADDON" 2>&1 | grep -q "CXXABI.*not found"; then
  echo "注意：系统的 C++ 运行库太旧，会议听写暂不区分发言人。升级后重启服务即可："
  echo "  sudo add-apt-repository -y ppa:ubuntu-toolchain-r/test && sudo apt-get update && sudo apt-get install -y --only-upgrade libstdc++6"
  echo "  sudo systemctl restart $SVC"
fi

# 扩展安装包：本次上传的 > 旧格式发布包里自带的 > 服务器上已有的；通用包换成本机的对外地址
install_extension() { # <zip>
  local tmp
  tmp=$(mktemp -d)
  unzip -q "$1" -d "$tmp/ext"
  node "$DIR/deploy/patch-extension.mjs" "$tmp/ext" "$PUBLIC_URL"
  (cd "$tmp/ext" && zip -qr "$tmp/out.zip" .)
  install -m 644 -o "$SVC" -g "$SVC" "$tmp/out.zip" "$APP/shared/meshwiki-beta.zip"
  rm -rf "$tmp"
}
if [ -n "$EXT_ARG" ] && [ -f "$EXT_ARG" ]; then
  install_extension "$EXT_ARG"
  echo "已更新扩展安装包"
elif [ -f "$DIR/extension/meshwiki-beta.zip" ]; then
  install -m 644 -o "$SVC" -g "$SVC" "$DIR/extension/meshwiki-beta.zip" "$APP/shared/meshwiki-beta.zip"
elif [ ! -f "$APP/shared/meshwiki-beta.zip" ]; then
  echo "注意：服务器上还没有测试版扩展安装包，/install 页面不提供下载（下次不加 --skip-extension 上传）"
fi

MEM=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)
[ "$MEM" -ge 300 ] || echo "注意：可用内存只有 ${MEM}MB，服务器启动约需 300MB（会用到交换分区，首次启动较慢）"

step "切换到新版本并重启"
# 上一个版本（current 不存在或指向无效时为空）
PREV=$(readlink -f "$APP/current" 2>/dev/null || true)
{ [ -n "$PREV" ] && [ -d "$PREV" ] && [[ "$PREV" == "$APP"/releases/* ]]; } || PREV=""
switch_to "$DIR"
if ! wait_health; then
  echo "新版本未能启动，最近的日志："
  journalctl -u "$SVC" -n 30 --no-pager || true
  if [ -n "$PREV" ] && [ -d "$PREV" ] && [ "$PREV" != "$DIR" ]; then
    echo "自动回退到 $(basename "$PREV")"
    switch_to "$PREV"
    wait_health && echo "已回退，服务正常" || echo "回退后仍未就绪"
  fi
  exit 1
fi
echo "服务器已就绪（本机 http://127.0.0.1:${PORT}）"

if [ "$SCHEME" = https ]; then step "重新加载 Caddy，检查 HTTPS（首次需要申请证书，最多等 90 秒）"; else step "重新加载 Caddy，检查对外访问（http，不申请证书）"; fi
systemctl enable --now caddy >/dev/null 2>&1
systemctl reload caddy || systemctl restart caddy
OK=0
for _ in $(seq 1 45); do
  if curl -fsS -o /dev/null --max-time 5 "$PUBLIC_URL/health" 2>/dev/null; then OK=1; break; fi
  sleep 2
done
if [ "$OK" = 1 ]; then
  echo "对外访问正常：$PUBLIC_URL"
  [ "$SCHEME" = https ] || echo "注意：http 模式下 MeshChat 语音输入不可用，复制按钮可能失效，密码明文传输"
elif [ "$SCHEME" = https ]; then
  echo "HTTPS 暂未就绪。常见原因：云服务商的安全组 / 防火墙没有放行 80 和 443 端口；域名没有解析到本机。"
  echo "查看证书申请日志：journalctl -u caddy -n 50 --no-pager"
else
  echo "对外访问暂未就绪（本机检查 $PUBLIC_URL 失败）。常见原因：云服务商的安全组 / 防火墙没有放行 80 端口。"
  echo "查看日志：journalctl -u caddy -n 50 --no-pager"
fi

# 只保留最近 3 个版本
ls -1d "$APP"/releases/* | sort | head -n -3 | while read -r old; do [ "$(readlink -f "$APP/current")" = "$old" ] || rm -rf "$old"; done

cat <<EOF

============================================================
 版本 $VERSION 安装完成，用时 $(( $(date +%s) - T0 )) 秒
 MeshWiki：$PUBLIC_URL/app
$( [ -d "$DIR/apps/chat/dist" ] && echo " MeshChat：$PUBLIC_URL/chat" || echo " MeshChat：非开源模块，开源版不含" )
 扩展安装：$PUBLIC_URL/install
 日志：journalctl -u $SVC -f      重启：systemctl restart $SVC
 回退：sudo bash $APP/current/deploy/install.sh --rollback
 开通套餐：sudo meshwiki-set-plan <邮箱> pro 365；发豆：sudo meshwiki-grant-beans <邮箱> <豆数> [原因]
 系统配置（AI 模型等）：$ETC/meshwiki.config.json，改后重启
============================================================
MESHWIKI_URL=$PUBLIC_URL
EOF
