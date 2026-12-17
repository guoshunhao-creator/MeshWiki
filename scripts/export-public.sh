#!/usr/bin/env bash
# 导出开源版（MeshWiki，AGPL-3.0）到一个独立的 git 仓库，单向镜像：私有仓库是唯一的源头，开源仓库只由本脚本更新。
# 在 Mac 上项目根目录执行（兼容 macOS 自带的 bash 3.2）：
#   bash scripts/export-public.sh [--out <目录>] [--skip-checks] [--push] [-m "提交说明"]
# 做的事：
#   1. 按允许清单复制文件（只取 git 管理的文件和未被忽略的新文件；meshwiki.config.json 等被忽略的文件不会带上）；
#   2. 去掉 MeshChat（apps/chat、apps/server/src/chat/ 等），把 src/chat-stub/index.ts 放到 src/chat/index.ts 作为替身；
#   3. 扫描密钥与个人信息（规则见下方，另加 scripts/public/private-patterns.txt 里的个人关键词，该文件不入库）；
#   4. 在导出目录里安装依赖、类型检查、测试（--skip-checks 跳过）；
#   5. 提交到导出目录的 git 仓库（全新历史，与私有仓库无关）；--push 时推送到它的 origin。
# 开源仓库第一次推送前，在导出目录里设置远程：git -C <目录> remote add origin git@github.com:<账号>/meshwiki.git
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT="$HOME/meshwiki-public"
CHECKS=1
PUSH=0
MSG=""
while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT="$2"; shift 2 ;;
    --skip-checks) CHECKS=0; shift ;;
    --push) PUSH=1; shift ;;
    -m) MSG="$2"; shift 2 ;;
    *) echo "未知参数：$1" >&2; exit 1 ;;
  esac
done
die() { echo "错误：$*" >&2; exit 1; }
step() { echo; echo "==> $*"; }
cd "$ROOT"

# ---- 允许清单：只导出这些路径（目录以 / 结尾） ----
ALLOW='
apps/extension/
apps/web/
apps/server/
apps/operat/
packages/
deploy/
scripts/config.mjs
scripts/config.d.mts
scripts/smoke-cloud.sh
scripts/export-public.sh
.gitignore
package.json
pnpm-lock.yaml
pnpm-workspace.yaml
tsconfig.base.json
meshwiki.config.example.json
meshwiki.models.example.json
'
# ---- 允许范围内仍要排除的（MeshChat 与个人环境；正则，匹配相对路径） ----
DENY='
^apps/server/src/chat/
^apps/server/src/chat-stub/
^apps/server/src/try-media\.ts$
^apps/server/test/(chat|chat-ai|chat-notes|anon|brief|keypoints|meeting|meeting-polish|meeting-speakers|meeting-stream|media|stickers|avatars|roles|web-search|tts|voiceAsr|operat)\.test\.ts$
^deploy/asr/
(^|/)fixtures/private/
\.bak
'

step "收集文件"
LIST=$(mktemp)
git ls-files --cached --others --exclude-standard | while IFS= read -r f; do
  [ -f "$f" ] || continue
  ok=0
  for a in $ALLOW; do
    case "$a" in
      */) case "$f" in "$a"*) ok=1 ;; esac ;;
      *) [ "$f" = "$a" ] && ok=1 ;;
    esac
    [ $ok = 1 ] && break
  done
  [ $ok = 1 ] || continue
  for d in $DENY; do
    if printf '%s\n' "$f" | grep -Eq -- "$d"; then ok=0; break; fi
  done
  [ $ok = 1 ] && printf '%s\n' "$f"
done > "$LIST"
echo "共 $(wc -l < "$LIST" | tr -d ' ') 个文件"

step "复制到 $OUT"
mkdir -p "$OUT"
[ -d "$OUT/.git" ] || git -C "$OUT" init -q -b main
# 清空导出目录（保留 .git 与依赖目录，下次安装更快）
find "$OUT" -mindepth 1 -maxdepth 1 ! -name .git ! -name node_modules -exec rm -rf {} +
rsync -a --files-from="$LIST" "$ROOT/" "$OUT/"
rm -f "$LIST"

# MeshChat 替身
mkdir -p "$OUT/apps/server/src/chat"
cp apps/server/src/chat-stub/index.ts "$OUT/apps/server/src/chat/index.ts"
# 开源版专用的文件（scripts/public/ 下维护）：说明、许可、一键安装脚本、GitHub Actions
for f in README.md LICENSE install.sh; do
  [ -f "scripts/public/$f" ] && cp "scripts/public/$f" "$OUT/$f"
done
[ -f "$OUT/LICENSE" ] || die "缺少 scripts/public/LICENSE（AGPL-3.0 全文）"
chmod 755 "$OUT/install.sh"
mkdir -p "$OUT/.github"
cp -R scripts/public/github/workflows "$OUT/.github/"
# 开源仓库地址（<账号>/<仓库>，写在 scripts/public/REPO）：填进安装脚本与 README 的下载地址
PUBLIC_REPO=$(tr -d ' \n' < scripts/public/REPO 2>/dev/null || true)
if [ -n "$PUBLIC_REPO" ]; then
  for f in install.sh README.md; do
    sed "s#__GITHUB_REPO__#$PUBLIC_REPO#g" "$OUT/$f" >"$OUT/$f.tmp" && mv "$OUT/$f.tmp" "$OUT/$f"
  done
  chmod 755 "$OUT/install.sh"
else
  echo "提示：没有 scripts/public/REPO（开源仓库 <账号>/<仓库>），安装脚本里的下载地址还是占位"
  [ $PUSH = 0 ] || die "推送前请先写 scripts/public/REPO"
fi

# 去掉只属于 MeshChat 的命令（package.json 的 scripts）
node - "$OUT" <<'JS'
const fs = require('fs');
const out = process.argv[2];
const edit = (file, fn) => { const p = `${out}/${file}`; const j = JSON.parse(fs.readFileSync(p, 'utf8')); fn(j); fs.writeFileSync(p, JSON.stringify(j, null, 2) + '\n'); };
edit('package.json', (j) => { j.scripts.serve = j.scripts.serve.replace(' --filter @meshwiki/chat', ''); j.license = 'AGPL-3.0-only'; });
edit('apps/server/package.json', (j) => { for (const k of ['try-media']) delete j.scripts?.[k]; });
// pnpm 工作区不含 spikes（未导出）
const ws = `${out}/pnpm-workspace.yaml`;
fs.writeFileSync(ws, fs.readFileSync(ws, 'utf8').replace(/\n\s*- spikes\/\*/, ''));
JS

# 锁文件：以私有仓库的为基础（版本保持一致），去掉未导出的包（apps/chat、spikes），GitHub Actions 按它精确安装
step "更新锁文件"
(cd "$OUT" && pnpm install --lockfile-only --no-frozen-lockfile >/dev/null) || die "生成锁文件失败"

step "扫描密钥与个人信息"
SCAN_FAIL=0
# 通用扫描的豁免：故意写着假密钥的测试（打码功能的测试用例）；个人关键词扫描不豁免
SCAN_SKIP='^\./packages/share/test/scan\.test\.ts:'
scan() { # 描述 正则 [不豁免]
  local hits
  hits=$(cd "$OUT" && grep -rInE --exclude-dir=node_modules --exclude-dir=.git --exclude=pnpm-lock.yaml -- "$2" . 2>/dev/null || true)
  [ -n "${3:-}" ] || hits=$(printf '%s\n' "$hits" | grep -vE "$SCAN_SKIP" || true)
  hits=$(printf '%s\n' "$hits" | sed '/^$/d' | head -5)
  if [ -n "$hits" ]; then echo "发现 $1："; echo "$hits" | cut -c1-160; SCAN_FAIL=1; fi
}
scan "OpenAI 类密钥" 'sk-[A-Za-z0-9_-]{20,}'
scan "Google 密钥" 'AIza[0-9A-Za-z_-]{30,}'
scan "Groq 密钥" 'gsk_[A-Za-z0-9]{20,}'
scan "Tavily 密钥" 'tvly-[A-Za-z0-9-]{10,}'
scan "GitHub 令牌" '(ghp_|github_pat_)[A-Za-z0-9_]{20,}'
scan "私钥" 'BEGIN [A-Z ]*PRIVATE KEY'
scan "配置里的真实值" '"(apiKey|pass|password|secret|token)"[[:space:]]*:[[:space:]]*"[^"<$]{12,}"'
if [ -f scripts/public/private-patterns.txt ]; then
  while IFS= read -r p; do
    case "$p" in ''|'#'*) continue ;; esac
    scan "个人信息（private-patterns.txt）" "$p" strict
  done < scripts/public/private-patterns.txt
else
  echo "提示：没有 scripts/public/private-patterns.txt（个人邮箱、主机名等关键词，一行一个正则），只做了通用扫描"
fi
if command -v gitleaks >/dev/null 2>&1; then
  gitleaks dir "$OUT" --no-banner --redact || SCAN_FAIL=1
fi
[ $SCAN_FAIL = 0 ] || die "扫描未通过，已停止（导出目录未提交）。处理后重新执行"
echo "未发现问题"

if [ $CHECKS = 1 ]; then
  step "安装依赖（导出目录）"
  (cd "$OUT" && pnpm install --no-frozen-lockfile --prefer-offline >/dev/null)
  step "类型检查"
  TC=$(cd "$OUT" && pnpm -r --if-present typecheck 2>&1 | grep -E "error TS|ERR_PNPM" || true)
  [ -z "$TC" ] || { echo "$TC" | head -30; die "类型检查失败"; }
  step "测试"
  (cd "$OUT" && pnpm -r --workspace-concurrency=1 --if-present test >/tmp/meshwiki-public-test.log 2>&1) || { grep -E "FAIL|Tests " /tmp/meshwiki-public-test.log | head -30; die "测试失败（完整输出 /tmp/meshwiki-public-test.log）"; }
  grep -E "Tests " /tmp/meshwiki-public-test.log | sed 's/\x1b\[[0-9;]*m//g'
fi

step "提交"
cd "$OUT"
git add -A
if git diff --cached --quiet; then
  echo "没有变化"
else
  git commit -q -m "${MSG:-同步 $(date +%Y-%m-%d)}"
  git log --oneline -1
fi
if [ $PUSH = 1 ]; then
  git remote get-url origin >/dev/null 2>&1 || die "导出目录还没有设置 origin"
  git push -u origin main
fi
echo
echo "完成：$OUT"
