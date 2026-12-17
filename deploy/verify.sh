#!/usr/bin/env bash
# 从任意一台机器检查已部署的服务（只读，不创建数据）：bash deploy/verify.sh https://<对外地址>
set -u
URL="${1%/}"
[ -n "$URL" ] || { echo "用法：bash deploy/verify.sh https://<对外地址>"; exit 2; }
PASS=0
FAIL=0
check() { # 名称 期望状态码 路径 [页面里应包含的文字]
  local name=$1 want=$2 path=$3 grep_for=${4:-}
  local body code ms
  body=$(mktemp)
  read -r code ms < <(curl -sS -o "$body" -w '%{http_code} %{time_total}' --max-time 15 "$URL$path" 2>/dev/null || echo "000 0")
  if [ "$code" = "$want" ] && { [ -z "$grep_for" ] || grep -q -- "$grep_for" "$body"; }; then
    printf '  ✓ %-28s %s  %4.0f ms\n' "$name" "$code" "$(awk "BEGIN{print $ms*1000}")"
    PASS=$((PASS + 1))
  else
    printf '  ✗ %-28s 得到 %s，期望 %s%s\n' "$name" "$code" "$want" "${grep_for:+（含“${grep_for}”）}"
    FAIL=$((FAIL + 1))
  fi
  rm -f "$body"
}
echo "检查 $URL"
check "健康检查" 200 /health '"ok":true'
check "站点首页（两个产品入口）" 200 / 'href="/chat"'
check "MeshWiki 云端网页" 200 /app '/theme-boot.js'
check "MeshChat" 200 /chat '/theme-boot.js'
check "页面风格启动脚本" 200 /theme-boot.js 'data-theme'
check "扩展安装说明页" 200 /install
check "测试版扩展下载" 200 /download/meshwiki-beta.zip
check "未登录访问账号接口" 401 /v1/me
check "不存在的分享" 404 /s/NoSuchId00
if [[ "$URL" == https://* ]]; then
  if curl -sS -o /dev/null --max-time 10 "$URL/health" 2>/dev/null; then
    echo "  ✓ HTTPS 证书有效（$(echo | openssl s_client -connect "$(echo "$URL" | sed 's#https://##; s#/.*##'):443" -servername "$(echo "$URL" | sed 's#https://##; s#/.*##')" 2>/dev/null | openssl x509 -noout -issuer 2>/dev/null | sed 's/.*O *= *\([^,]*\).*/\1/')）"
    PASS=$((PASS + 1))
  else
    echo "  ✗ HTTPS 证书无效或无法连接"
    FAIL=$((FAIL + 1))
  fi
fi
echo "通过 $PASS 项，失败 $FAIL 项"
[ "$FAIL" = 0 ]
