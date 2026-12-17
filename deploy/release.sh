#!/usr/bin/env bash
# 在 Mac 上执行（项目根目录）：检查、构建并打出发布包。注意兼容 macOS 自带的 bash 3.2（变量后紧跟中文时要写成 ${VAR}）。
#   bash deploy/release.sh --url https://<对外地址> [--skip-checks]
# 产物：~/meshwiki-releases/meshwiki-<版本>.tar.gz（服务器代码、网页与 MeshChat 构建产物，约 5MB）
#       ~/meshwiki-releases/meshwiki-<版本>-extension.zip（测试版扩展安装包，含本地检索模型，较大；单独上传，可跳过）
# 然后：bash deploy/push.sh <ssh 目标>
set -euo pipefail
cd "$(dirname "$0")/.."

URL=""
CHECKS=1
while [ $# -gt 0 ]; do
  case "$1" in
    --url) URL="${2%/}"; shift 2 ;;
    --skip-checks) CHECKS=0; shift ;;
    *) echo "未知参数：$1"; exit 2 ;;
  esac
done
[ -n "$URL" ] || { echo "请用 --url 指定对外地址，如 --url https://1-2-3-4.sslip.io（或 http 模式：--url http://1.2.3.4）"; exit 2; }
case "$URL" in
  https://*) ;;
  http://*) echo "注意：http 地址——MeshChat 语音输入不可用，复制按钮可能失效，密码明文传输。push.sh 需要加 --http" ;;
  *) echo "--url 需要以 https:// 或 http:// 开头"; exit 2 ;;
esac

T0=$(date +%s)
step() { echo; echo "==> [$(( $(date +%s) - T0 ))s] $*"; }

step "安装依赖（与锁文件一致）"
pnpm install --frozen-lockfile

if [ "$CHECKS" = 1 ]; then
  step "类型检查与单元测试（--skip-checks 可跳过）"
  pnpm typecheck
  pnpm test
fi

# 开源版没有 apps/chat（MeshChat 为非开源模块）
HAS_CHAT=0
[ -d apps/chat ] && HAS_CHAT=1
step "构建网页（MeshWiki 云端 / 分享页）与 MeshChat"
if [ $HAS_CHAT = 1 ]; then pnpm --filter @meshwiki/web --filter @meshwiki/chat build; else pnpm --filter @meshwiki/web build; fi

step "打包测试版扩展（默认服务器：${URL}）"
rm -f apps/extension/dist/*.zip
WXT_SHARE_SERVER="$URL" pnpm zip:beta
ZIP=$(ls -t apps/extension/dist/*-chrome.zip | head -1)

VERSION=$(date +%Y%m%d-%H%M%S)
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
step "组装发布包 $VERSION"
EXCL=(--exclude node_modules --exclude dist --exclude test --exclude fixtures --exclude eval --exclude '.wxt' --exclude '.output')
cp package.json pnpm-lock.yaml pnpm-workspace.yaml meshwiki.config.example.json meshwiki.models.example.json "$STAGE/"
[ -f .npmrc ] && cp .npmrc "$STAGE/"
mkdir -p "$STAGE/scripts" "$STAGE/apps"
cp scripts/config.mjs scripts/config.d.mts "$STAGE/scripts/"
rsync -a deploy "$STAGE/"
rsync -a "${EXCL[@]}" packages "$STAGE/"
rsync -a "${EXCL[@]}" --exclude data apps/server "$STAGE/apps/"
# 其余工作区包只需要 package.json（锁文件校验要求齐全）；网页与 MeshChat 带上构建产物
for d in apps/* spikes/*; do
  [ -f "$d/package.json" ] || continue
  mkdir -p "$STAGE/$d"
  cp "$d/package.json" "$STAGE/$d/"
done
rsync -a apps/web/dist "$STAGE/apps/web/"
if [ $HAS_CHAT = 1 ]; then rsync -a apps/chat/dist "$STAGE/apps/chat/"; fi
echo "$VERSION" >"$STAGE/VERSION"
echo "$URL" >"$STAGE/BUILT_FOR_URL"
# 不能进发布包的东西：密钥配置、真实会话数据
if [ -n "$(find "$STAGE" -name meshwiki.config.json -o -name meshwiki.models.json -o -path '*fixtures/private*')" ]; then echo "发布包里混入了密钥配置或隐私数据，已中止"; exit 1; fi

OUT="$HOME/meshwiki-releases"
mkdir -p "$OUT"
PKG="$OUT/meshwiki-$VERSION.tar.gz"
# macOS 的 tar 默认会带上扩展属性与 ._ 文件，Linux 解压时会报警告
COPYFILE_DISABLE=1 tar --no-mac-metadata -czf "$PKG" -C "$STAGE" . 2>/dev/null || COPYFILE_DISABLE=1 tar -czf "$PKG" -C "$STAGE" .
cp "$ZIP" "${PKG%.tar.gz}-extension.zip"

step "恢复本机扩展的构建（打包测试版时 dist/chrome-mv3 被改成了 ${URL}）"
pnpm build >/dev/null

echo
echo "完成（用时 $(( $(date +%s) - T0 )) 秒）："
echo "  发布包     ${PKG}（$(du -h "$PKG" | cut -f1)）"
echo "  扩展安装包 ${PKG%.tar.gz}-extension.zip（$(du -h "${PKG%.tar.gz}-extension.zip" | cut -f1)）"
echo "下一步：bash deploy/push.sh <ssh 目标，如 hgs@100.106.131.74>"
