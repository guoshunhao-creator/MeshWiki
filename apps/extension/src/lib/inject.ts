/**
 * 内容脚本补注入（仅后台使用）。
 * Chrome 只在页面加载时注入内容脚本：扩展安装/更新后，已打开的标签页里没有（或只有失效的旧）脚本，
 * 不刷新页面就无法采集。这里按 manifest 中的 content_scripts 配置，把脚本补注入到已打开的匹配标签页。
 * 重复注入是安全的：新脚本启动时会先停掉同一页面中的旧实例。
 */

interface ScriptEntry {
  patterns: RegExp[];
  files: string[];
}

/** 把 match pattern（如 https://chatgpt.com/*）转为正则；与 Chrome 一致，未写端口时匹配任意端口 */
function patternToRegExp(p: string): RegExp {
  const esc = (x: string) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  const m = /^([^:]+):\/\/([^/]+)(\/.*)$/.exec(p);
  if (!m) return new RegExp(`^${esc(p)}$`);
  const [, scheme, host, path] = m;
  const port = host!.includes(':') ? '' : '(:\\d+)?';
  return new RegExp(`^${esc(scheme!)}://${esc(host!)}${port}${esc(path!)}$`);
}

function scriptEntries(): ScriptEntry[] {
  return (browser.runtime.getManifest().content_scripts ?? []).map((cs) => ({
    patterns: (cs.matches ?? []).map(patternToRegExp),
    files: cs.js ?? [],
  }));
}

/** 向指定标签页注入与其 URL 匹配的内容脚本；返回是否注入了 */
export async function injectIntoTab(tabId: number, url: string | undefined): Promise<boolean> {
  if (!url) return false;
  const entry = scriptEntries().find((e) => e.patterns.some((re) => re.test(url)));
  if (!entry?.files.length) return false;
  await browser.scripting.executeScript({ target: { tabId }, files: entry.files as never });
  return true;
}

/** 向所有已打开的匹配标签页注入（扩展安装/更新时调用） */
export async function injectIntoOpenTabs(): Promise<number> {
  let n = 0;
  const tabs = await browser.tabs.query({});
  for (const tab of tabs) {
    if (tab.id == null || tab.discarded) continue;
    try {
      if (await injectIntoTab(tab.id, tab.url)) n++;
    } catch {
      /* 标签页正在加载、已关闭或无权限，忽略 */
    }
  }
  return n;
}
