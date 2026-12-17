#!/usr/bin/env bash
# 云端冒烟：临时端口 + 临时数据目录启动服务器，跑一遍关键路径，结束后自动退出（不留进程）
set -u
cd "$(dirname "$0")/.."
D=$(mktemp -d)
P=18799
# 单个 node 进程（不经 pnpm/tsx 包装），perl alarm 兜底 40 秒后自动退出；脚本结束时主动结束
(cd apps/server && ADMIN_TOKEN=smoke-admin PORT=$P DATA_DIR=$D PUBLIC_URL=http://127.0.0.1:$P exec perl -e 'alarm 40; exec @ARGV' node --import tsx src/main.ts) >"$D/log" 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null' EXIT
for i in $(seq 1 30); do curl -s -o /dev/null "http://127.0.0.1:$P/app" && break; sleep 0.5; done
B=http://127.0.0.1:$P
J='content-type: application/json'
echo "app 页: $(curl -s -o /dev/null -w '%{http_code}' $B/app) $(curl -s $B/app | grep -o '<div id="root"' | head -1)"
C=$(curl -s -D - -o /dev/null -H "$J" -d '{"email":"smoke@example.com","password":"password123","client":"web"}' $B/v1/auth/register | grep -i set-cookie | sed 's/.*mw_session=\([^;]*\).*/\1/')
echo "注册拿到 cookie: ${C:+是}"
W=$(curl -s -H "$J" -H "cookie: mw_session=$C" -H 'x-mw-csrf: 1' -d '{"name":"冒烟"}' $B/v1/workspaces)
echo "建工作区: $W"
WS=$(echo "$W" | sed 's/.*"id":"\([^"]*\)".*/\1/')
I=$(curl -s -H "$J" -H "cookie: mw_session=$C" -H 'x-mw-csrf: 1' -d '{"role":"viewer"}' $B/v1/workspaces/$WS/invites)
echo "邀请: $I"
CODE=$(echo "$I" | sed 's/.*"code":"\([^"]*\)".*/\1/')
echo "join 页: $(curl -s -o /dev/null -w '%{http_code}' $B/join/$CODE)"
echo "me: $(curl -s -H "cookie: mw_session=$C" $B/v1/me | head -c 300)"
echo "套餐目录: $(curl -s $B/v1/plans | head -c 120)…"
(cd apps/server && ADMIN_TOKEN=smoke-admin PORT=$P node --import tsx src/set-plan.ts smoke@example.com pro 30 冒烟) 2>&1 | tail -1
echo "开通后: $(curl -s -H "cookie: mw_session=$C" $B/v1/me | grep -o '"plan":{[^}]*}' | head -c 200)"
sleep 0.2
echo "--- 服务器日志尾"; tail -5 "$D/log"
