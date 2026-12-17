/** 调试台网页：手工填 ActionRequest、确认 / 撤回 / 撤销，看状态、审计、发件箱与写入的知识 */
export const CONSOLE_HTML = `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><title>MeshOperat 调试台</title>
<style>
body{font:14px/1.5 system-ui,sans-serif;margin:0;padding:16px;background:#fafafa;color:#18181b}
h1{font-size:18px;margin:0 0 12px}h2{font-size:14px;margin:16px 0 6px}
.row{display:flex;gap:16px;flex-wrap:wrap}.col{flex:1;min-width:320px}
textarea{width:100%;height:300px;font:12px/1.4 ui-monospace,monospace;box-sizing:border-box}
pre{background:#fff;border:1px solid #e4e4e7;padding:8px;overflow:auto;max-height:360px;font-size:12px;white-space:pre-wrap}
button{margin:2px 4px 2px 0;padding:4px 10px}input{padding:3px 6px}
</style></head><body>
<h1>MeshOperat 调试台</h1>
<div class="row">
<div class="col">
  <div>模板：<button data-t="event">日程</button><button data-t="mail">邮件</button><button data-t="notes">纪要</button>
  发起人 <input id="actor" value="me" size="8"></div>
  <textarea id="req"></textarea>
  <div><button id="plan">plan</button>
  动作 ID <input id="aid" size="20"> 落点 <input id="target" size="14" placeholder="缺省">
  <button id="exec">execute</button><button id="cancel">cancel</button><button id="undo">undo</button><button id="get">get</button></div>
  <h2>结果</h2><pre id="out"></pre>
</div>
<div class="col">
  <h2>最近的动作 <button id="list">刷新</button></h2><pre id="actions"></pre>
  <h2>审计</h2><pre id="audit"></pre>
  <h2>发件箱（模拟发信）</h2><pre id="outbox"></pre>
  <h2>写入的知识</h2><pre id="wiki"></pre>
</div></div>
<script>
const $ = (id) => document.getElementById(id);
const hour = 3600e3, next = Math.ceil(Date.now() / hour) * hour + 24 * hour;
const T = {
  event: { kind: 'calendar.create_event', actor: { account_id: 'me', tz: 'Asia/Shanghai', lang: 'zh', name: '小明' }, source: { app: 'console' }, idempotency_key: '', params: { title: '周会', start: next, end: next + hour, tz: 'Asia/Shanghai', location: '3 楼会议室', attendees: [{ name: '甲', account_id: 'amy' }, { name: '乙', account_id: 'closed-bob' }, { name: 'Carol', email: 'carol@example.com' }] } },
  mail: { kind: 'mail.send', actor: { account_id: 'me', tz: 'Asia/Shanghai', lang: 'zh', name: '小明' }, source: { app: 'console' }, idempotency_key: '', params: { to: [{ name: '甲', account_id: 'amy' }, { name: 'Carol', email: 'carol@example.com' }], subject: '会议纪要', body: '大家好：\\n\\n附上今天的纪要。\\n\\n小明', copy_me: true } },
  notes: { kind: 'notes.write', actor: { account_id: 'me', tz: 'Asia/Shanghai', lang: 'zh', name: '小明' }, source: { app: 'console' }, idempotency_key: '', params: { ref: 'chat-notes:demo', title: '周会纪要', markdown: '## 结论\\n- 周三上线', origin: '调试台' } },
};
const show = (el, v) => { const t = typeof v === 'string' ? v : JSON.stringify(v, null, 2); if ($(el).tagName === 'TEXTAREA') $(el).value = t; else $(el).textContent = t; };
const call = async (method, path, body) => {
  const r = await fetch(path, { method, headers: { 'content-type': 'application/json', 'x-actor': $('actor').value }, body: body === undefined ? undefined : JSON.stringify(body) });
  return r.json();
};
const refresh = async () => {
  show('actions', (await call('GET', '/op/v1/actions')).map?.((a) => a.id + '  ' + a.kind + '  ' + a.status + '  ' + a.target) ?? '');
  show('audit', (await call('GET', '/op/v1/audit')).map?.((a) => new Date(Number(a.at)).toLocaleTimeString() + '  ' + a.event + '  ' + a.kind + '  ' + (a.target || '') + '  ' + a.summary) ?? '');
  show('outbox', await call('GET', '/debug/outbox'));
  show('wiki', await call('GET', '/debug/wiki'));
};
const use = (s) => { show('out', s); if (s.id) $('aid').value = s.id; refresh(); };
for (const b of document.querySelectorAll('[data-t]')) b.onclick = () => { const x = structuredClone(T[b.dataset.t]); x.idempotency_key = 'console-' + Date.now(); show('req', x); };
$('plan').onclick = async () => use(await call('POST', '/op/v1/actions', JSON.parse($('req').value)));
$('exec').onclick = async () => use(await call('POST', '/op/v1/actions/' + $('aid').value + '/execute', $('target').value ? { target: $('target').value } : {}));
$('cancel').onclick = async () => use(await call('POST', '/op/v1/actions/' + $('aid').value + '/cancel'));
$('undo').onclick = async () => use(await call('POST', '/op/v1/actions/' + $('aid').value + '/undo'));
$('get').onclick = async () => use(await call('GET', '/op/v1/actions/' + $('aid').value));
$('list').onclick = refresh;
document.querySelector('[data-t=event]').click();
refresh();
setInterval(refresh, 3000);
</script></body></html>`;
