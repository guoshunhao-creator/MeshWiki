#!/usr/bin/env bash
# MeshWiki 一键安装（macOS / Linux）。从 GitHub Releases 下载最新版并安装；再次执行即升级（失败自动回到上一版）。
#
# 个人使用（装在自己电脑上，只本机访问；不需要 sudo）：
#   curl -fsSL https://raw.githubusercontent.com/guoshunhao-creator/MeshWiki/main/install.sh | bash
#
# 团队使用（装在 Linux 云服务器上，自动申请 HTTPS 证书、每日备份；需要 root）：
#   curl -fsSL https://raw.githubusercontent.com/guoshunhao-creator/MeshWiki/main/install.sh | sudo bash -s -- --server --host wiki.example.com --postgres
#
# 选项：
#   --server              团队云端模式（Ubuntu / Debian），其余参数交给 deploy/install.sh：
#                         --host <域名>（缺省用 <公网IP>.sslip.io）、--postgres（本机安装 PostgreSQL）、--http（不申请证书）、--dir <安装目录>
#   --version <版本>       安装指定版本（如 v0.1.0；缺省最新版）
#   --port <端口>          个人模式的端口（缺省 8787）
#   --prefix <目录>        个人模式的安装目录（缺省 ~/.meshwiki）
#   --no-service          个人模式不注册开机自启（只安装，打印启动命令）
#   --uninstall [--purge] 卸载个人模式（缺省保留数据与配置；--purge 一并删除）
#   --from <目录>          使用本地的发布文件（meshwiki-server.tar.gz、meshwiki-extension.zip），不下载（测试用）
set -euo pipefail
# 整个脚本放在一个代码块里：经 curl | bash 执行时，bash 先读完全部内容再执行（中途的命令不会吞掉后面的脚本）
{
REPO="${MESHWIKI_REPO:-guoshunhao-creator/MeshWiki}"
NODE_MAJOR=24
MODE=personal
VERSION=latest
PORT=""
PREFIX="$HOME/.meshwiki"
SERVICE=1
FROM=""
UNINSTALL=0
PURGE=0
SERVER_ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --server) MODE=server; shift ;;
    --version) VERSION="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --prefix) PREFIX="${2%/}"; shift 2 ;;
    --no-service) SERVICE=0; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    --purge) PURGE=1; shift ;;
    --from) FROM="${2%/}"; shift 2 ;;
    --host | --dir | --config | --models) SERVER_ARGS+=("$1" "$2"); shift 2 ;;
    --postgres | --http) SERVER_ARGS+=("$1"); shift ;;
    -h | --help) echo "用法见 https://github.com/$REPO#安装"; exit 0 ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done

T0=$(date +%s)
step() { echo; echo "==> [$(( $(date +%s) - T0 ))s] $*"; }
die() { echo "错误：$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "缺少命令 ${1}，请先安装后重试"; }

OS=$(uname -s)
ARCH=$(uname -m)
SERVER_PKG=meshwiki-server.tar.gz
EXT_PKG=meshwiki-extension.zip

# 下载发布文件：<文件名> <保存到>
fetch() {
  if [ -n "$FROM" ]; then
    [ -f "$FROM/$1" ] || die "找不到 $FROM/$1"
    cp "$FROM/$1" "$2"
    return
  fi
  case "$REPO" in *guoshunhao-creator/MeshWiki*) die "安装脚本里没有写仓库地址，请用 MESHWIKI_REPO=<账号>/<仓库> 指定" ;; esac
  local base="https://github.com/$REPO/releases"
  local url
  if [ "$VERSION" = latest ]; then url="$base/latest/download/$1"; else url="$base/download/$VERSION/$1"; fi
  echo "下载 $url"
  curl -fL --retry 3 --progress-bar -o "$2" "$url" || die "下载失败：$url"
}

# ======================= 团队云端模式 =======================
if [ "$MODE" = server ]; then
  [ "$OS" = Linux ] || die "团队云端模式只支持 Linux 服务器（Ubuntu / Debian）"
  [ "$(id -u)" = 0 ] || die "团队云端模式需要 root：curl … | sudo bash -s -- --server …"
  need curl
  need tar
  TMP=$(mktemp -d)
  trap 'rm -rf "$TMP"' EXIT
  step "下载 MeshWiki（${VERSION}）"
  fetch "$SERVER_PKG" "$TMP/$SERVER_PKG"
  fetch "$EXT_PKG" "$TMP/$EXT_PKG"
  V=$(tar -xzOf "$TMP/$SERVER_PKG" ./VERSION 2>/dev/null)
  mv "$TMP/$SERVER_PKG" "$TMP/meshwiki-$V.tar.gz"
  tar -xzf "$TMP/meshwiki-$V.tar.gz" -C "$TMP" ./deploy/install.sh
  step "安装版本 $V（deploy/install.sh）"
  bash "$TMP/deploy/install.sh" "$TMP/meshwiki-$V.tar.gz" --extension "$TMP/$EXT_PKG" ${SERVER_ARGS[@]+"${SERVER_ARGS[@]}"}
  exit $?
fi

# ======================= 个人模式 =======================
[ "$(id -u)" != 0 ] || die "个人安装不要用 sudo（装在当前用户目录下）；团队服务器请加 --server"
LABEL=io.meshwiki.server
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT="$UNIT_DIR/meshwiki.service"
ENV_FILE="$PREFIX/config/meshwiki.env"
has_user_systemd() { [ "$OS" = Linux ] && command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; }

stop_service() {
  if [ "$OS" = Darwin ]; then
    [ -f "$PLIST" ] && launchctl bootout "gui/$(id -u)" "$PLIST" >/dev/null 2>&1 || true
  elif has_user_systemd; then
    systemctl --user stop meshwiki >/dev/null 2>&1 || true
  fi
  if [ -f "$PREFIX/server.pid" ]; then kill "$(cat "$PREFIX/server.pid")" >/dev/null 2>&1 || true; rm -f "$PREFIX/server.pid"; fi
}

if [ "$UNINSTALL" = 1 ]; then
  step "卸载 MeshWiki（$PREFIX）"
  stop_service
  if [ "$OS" = Darwin ]; then rm -f "$PLIST"; elif has_user_systemd; then systemctl --user disable meshwiki >/dev/null 2>&1 || true; rm -f "$UNIT"; systemctl --user daemon-reload || true; fi
  if [ "$PURGE" = 1 ]; then
    rm -rf "$PREFIX"
    echo "已删除全部文件（含数据与配置）"
  else
    rm -rf "$PREFIX/releases" "$PREFIX/current" "$PREFIX/node" "$PREFIX/tools" "$PREFIX/upload" "$PREFIX/extension" "$PREFIX/bin"
    echo "已卸载程序；数据与配置保留在 $PREFIX/data、$PREFIX/config（彻底删除：加 --purge）"
  fi
  echo "浏览器里的扩展请在 chrome://extensions 中移除"
  exit 0
fi

need curl
need tar
need unzip
mkdir -p "$PREFIX"/{releases,config,data,upload,logs,bin}

# 端口：参数 > 上次安装的设置 > 8787
[ -n "$PORT" ] || PORT=$(sed -n 's/^PORT=//p' "$ENV_FILE" 2>/dev/null || true)
[ -n "$PORT" ] || PORT=8787
URL="http://localhost:$PORT"

# ---------------- Node.js ----------------
NODE=""
if command -v node >/dev/null 2>&1 && node -v | grep -q "^v$NODE_MAJOR\."; then NODE=$(command -v node); fi
[ -n "$NODE" ] || { [ -x "$PREFIX/node/bin/node" ] && NODE="$PREFIX/node/bin/node"; }
if [ -z "$NODE" ]; then
  case "$OS" in Darwin) PLAT=darwin ;; Linux) PLAT=linux ;; *) die "不支持的系统：$OS" ;; esac
  case "$ARCH" in x86_64 | amd64) NARCH=x64 ;; arm64 | aarch64) NARCH=arm64 ;; *) die "不支持的处理器架构：$ARCH" ;; esac
  step "安装 Node.js ${NODE_MAJOR}（只装在 $PREFIX/node，不影响系统）"
  DIST="https://nodejs.org/dist/latest-v$NODE_MAJOR.x"
  SUMS=$(curl -fsSL "$DIST/SHASUMS256.txt") || die "无法访问 nodejs.org"
  FILE=$(printf '%s\n' "$SUMS" | grep -o "node-v$NODE_MAJOR\.[0-9.]*-$PLAT-$NARCH\.tar\.gz" | head -1)
  [ -n "$FILE" ] || die "找不到适合 $PLAT-$NARCH 的 Node.js"
  curl -fL --retry 3 --progress-bar -o "$PREFIX/upload/$FILE" "$DIST/$FILE"
  WANT=$(printf '%s\n' "$SUMS" | grep " $FILE\$" | cut -d' ' -f1)
  if command -v shasum >/dev/null 2>&1; then GOT=$(shasum -a 256 "$PREFIX/upload/$FILE" | cut -d' ' -f1); else GOT=$(sha256sum "$PREFIX/upload/$FILE" | cut -d' ' -f1); fi
  [ "$WANT" = "$GOT" ] || die "Node.js 安装包校验失败"
  rm -rf "$PREFIX/node"
  mkdir -p "$PREFIX/node"
  tar -xzf "$PREFIX/upload/$FILE" -C "$PREFIX/node" --strip-components 1
  rm -f "$PREFIX/upload/$FILE"
  NODE="$PREFIX/node/bin/node"
fi
NODE_DIR=$(dirname "$NODE")
export PATH="$NODE_DIR:$PREFIX/tools/bin:$PATH"
echo "Node $("$NODE" -v)（$NODE）"

# ---------------- 下载 ----------------
step "下载 MeshWiki（${VERSION}）"
fetch "$SERVER_PKG" "$PREFIX/upload/$SERVER_PKG"
fetch "$EXT_PKG" "$PREFIX/upload/$EXT_PKG"
V=$(tar -xzOf "$PREFIX/upload/$SERVER_PKG" ./VERSION 2>/dev/null)

# ---------------- pnpm（版本与发布包一致） ----------------
PNPM_VERSION=$(tar -xzOf "$PREFIX/upload/$SERVER_PKG" ./package.json 2>/dev/null | sed -n 's/.*"packageManager": *"pnpm@\([^"]*\)".*/\1/p')
if [ "$(pnpm -v 2>/dev/null || true)" != "$PNPM_VERSION" ]; then
  step "安装 pnpm $PNPM_VERSION（装在 $PREFIX/tools）"
  "$NODE_DIR/npm" install -g --silent --prefix "$PREFIX/tools" "pnpm@$PNPM_VERSION" >/dev/null
fi
PNPM=$(command -v pnpm)

# ---------------- 解压与依赖 ----------------
DIR="$PREFIX/releases/$V"
step "安装版本 $V"
rm -rf "$DIR"
mkdir -p "$DIR"
tar -xzf "$PREFIX/upload/$SERVER_PKG" -C "$DIR" 2>&1 | grep -v "default locale" || true
if [ ! -f "$PREFIX/config/meshwiki.config.json" ]; then
  cp "$DIR/meshwiki.config.example.json" "$PREFIX/config/meshwiki.config.json"
  echo "已生成配置 $PREFIX/config/meshwiki.config.json（AI 模型等，按需填写）"
fi
ln -sfn "$PREFIX/config/meshwiki.config.json" "$DIR/meshwiki.config.json"
[ ! -f "$PREFIX/config/meshwiki.models.json" ] || ln -sfn "$PREFIX/config/meshwiki.models.json" "$DIR/meshwiki.models.json"
(cd "$DIR" && CI=1 "$PNPM" install --frozen-lockfile --prod --filter '@meshwiki/server...' --reporter=append-only 2>&1 | tail -3)

# ---------------- 运行参数与启动命令 ----------------
if [ ! -f "$ENV_FILE" ]; then
  cat >"$ENV_FILE" <<EOF
# MeshWiki 运行参数（修改后重新执行安装命令，或重启服务）
PORT=$PORT
# 只允许本机访问；要让局域网里的其他设备访问改为 0.0.0.0
HOST=127.0.0.1
PUBLIC_URL=$URL
DATA_DIR=$PREFIX/data
NODE_ENV=production
# 使用 PostgreSQL 时填写（不填用内置的 PGlite，数据库在 DATA_DIR）：
# DATABASE_URL=postgres://user:pass@127.0.0.1:5432/meshwiki
EOF
  chmod 600 "$ENV_FILE"
fi
cat >"$PREFIX/bin/meshwiki-server" <<EOF
#!/bin/bash
# 启动 MeshWiki 服务器（开机自启的服务调用它；也可以直接在终端执行）
set -a; . "$ENV_FILE"; set +a
cd "$PREFIX/current/apps/server" && exec "$NODE" --import tsx src/main.ts
EOF
chmod 755 "$PREFIX/bin/meshwiki-server"

health() { # 等服务器就绪（最多 90 秒）
  for _ in $(seq 1 90); do
    curl -fsS -o /dev/null "http://127.0.0.1:$PORT/health" 2>/dev/null && return 0
    sleep 1
  done
  return 1
}
start_service() {
  if [ "$SERVICE" = 0 ]; then return 0; fi
  if [ "$OS" = Darwin ]; then
    mkdir -p "$(dirname "$PLIST")"
    cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$PREFIX/bin/meshwiki-server</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$PREFIX/logs/server.log</string>
  <key>StandardErrorPath</key><string>$PREFIX/logs/server.log</string>
</dict></plist>
EOF
    launchctl bootout "gui/$(id -u)" "$PLIST" >/dev/null 2>&1 || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
  elif has_user_systemd; then
    mkdir -p "$UNIT_DIR"
    cat >"$UNIT" <<EOF
[Unit]
Description=MeshWiki server

[Service]
ExecStart=/bin/bash $PREFIX/bin/meshwiki-server
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF
    systemctl --user daemon-reload
    systemctl --user enable meshwiki >/dev/null 2>&1
    systemctl --user restart meshwiki
  else
    echo "没有可用的 systemd 用户服务：先在后台启动（不会开机自启；重启电脑后执行 $PREFIX/bin/meshwiki-server）"
    nohup "$PREFIX/bin/meshwiki-server" </dev/null >>"$PREFIX/logs/server.log" 2>&1 &
    echo $! >"$PREFIX/server.pid"
  fi
}

# 端口被别的程序占用（不是上一版 MeshWiki）时提前停下
if [ ! -e "$PREFIX/current" ] && curl -fsS -o /dev/null --max-time 2 "http://127.0.0.1:$PORT/" 2>/dev/null; then
  die "端口 $PORT 已被其他程序占用，请换一个端口：加 --port 18787"
fi

PREV=""
[ -L "$PREFIX/current" ] && PREV=$(cd "$PREFIX/current" 2>/dev/null && pwd -P || true)
step "启动服务器"
stop_service
ln -sfn "$DIR" "$PREFIX/current"
if [ "$SERVICE" = 1 ]; then
  start_service
  if ! health; then
    echo "新版本未能启动，最近的日志："
    tail -n 30 "$PREFIX/logs/server.log" 2>/dev/null || journalctl --user -u meshwiki -n 30 --no-pager 2>/dev/null || true
    if [ -n "$PREV" ] && [ -d "$PREV" ] && [ "$PREV" != "$DIR" ]; then
      echo "回到上一版 $(basename "$PREV")"
      stop_service
      ln -sfn "$PREV" "$PREFIX/current"
      start_service
      health && echo "已回到上一版，服务正常" || echo "上一版也未能启动"
    fi
    exit 1
  fi
  echo "服务器已就绪：$URL"
fi

# ---------------- 扩展 ----------------
step "准备浏览器扩展"
rm -rf "$PREFIX/extension"
unzip -q "$PREFIX/upload/$EXT_PKG" -d "$PREFIX/extension"
"$NODE" "$DIR/deploy/patch-extension.mjs" "$PREFIX/extension" "$URL"

# 只保留最近 3 个版本
CUR=$(cd "$PREFIX/current" && pwd -P)
ls -1d "$PREFIX"/releases/* 2>/dev/null | sort | sed '$d' | sed '$d' | sed '$d' | while read -r old; do [ "$old" = "$CUR" ] || rm -rf "$old"; done 2>/dev/null || true

if [ "$SERVICE" = 1 ]; then RUN_NOTE="已设为开机自启"; else RUN_NOTE="未注册开机自启，启动：$PREFIX/bin/meshwiki-server"; fi
cat <<EOF

============================================================
 MeshWiki $V 安装完成（用时 $(( $(date +%s) - T0 )) 秒）
 网页：      $URL/app   （$RUN_NOTE）
 浏览器扩展：Chrome 打开 chrome://extensions → 打开“开发者模式” →
             “加载已解压的扩展程序” → 选择 $PREFIX/extension
             （升级后在 chrome://extensions 里点扩展的“重新加载”）
 配置：      $PREFIX/config/meshwiki.config.json（AI 模型等）
             $ENV_FILE（端口、数据库等），改后重新执行安装命令
 数据：      $PREFIX/data（备份这个目录即可）
 日志：      $PREFIX/logs/server.log
 升级：      重新执行安装命令
 卸载：      加 --uninstall（保留数据）或 --uninstall --purge
============================================================
EOF
exit 0
}
