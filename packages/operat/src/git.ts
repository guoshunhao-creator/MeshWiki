import { OpError } from './actions';
import { safeFetch, type NetDeps } from './net';

/**
 * Git 仓库（GitHub / Gitee）：用个人访问令牌经接口写文件，不需要克隆仓库。
 * - GitHub：令牌只需这个仓库的 Contents 读写权限（fine-grained token）；
 * - Gitee：私人令牌勾选 projects。
 * 同一路径再次写入时带上原文件的 sha 覆盖（更新纪要）；撤销即删除文件。
 */
export type GitHost = 'github' | 'gitee';
export interface GitConfig {
  host: GitHost;
  repo: string;
  branch: string;
}

const API: Record<GitHost, string> = { github: 'https://api.github.com', gitee: 'https://gitee.com/api/v5' };
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const encPath = (p: string) => p.split('/').map(encodeURIComponent).join('/');

function req(cfg: GitConfig, token: string, method: string, path: string, body: Record<string, unknown> | null, net: NetDeps, query: Record<string, string> = {}) {
  const u = new URL(`${API[cfg.host]}${path}`);
  for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
  const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'MeshOperat' };
  let payload = body;
  if (cfg.host === 'github') {
    headers.authorization = `Bearer ${token}`;
    headers['x-github-api-version'] = '2022-11-28';
  } else if (method === 'GET' || method === 'DELETE') u.searchParams.set('access_token', token);
  else payload = { ...body, access_token: token };
  if (payload) headers['content-type'] = 'application/json';
  return safeFetch(u.toString(), { method, headers, body: payload ? JSON.stringify(payload) : undefined }, net);
}

const fail = (r: Response, what: string) => {
  if (r.status === 401) return new OpError('令牌无效或已过期');
  if (r.status === 403) return new OpError('令牌没有写这个仓库的权限');
  if (r.status === 404) return new OpError('找不到仓库或分支，请检查名称和令牌权限');
  return new OpError(`${what}失败（${r.status}）`);
};

/** 检查仓库能访问、令牌能写；返回缺省分支 */
export async function checkRepo(cfg: Omit<GitConfig, 'branch'> & { branch?: string }, token: string, net: NetDeps = {}): Promise<string> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(cfg.repo)) throw new OpError('仓库请写成“用户名/仓库名”');
  const r = await req({ ...cfg, branch: '' }, token, 'GET', `/repos/${cfg.repo}`, null, net);
  if (!r.ok) throw fail(r, '访问仓库');
  const j = (await r.json()) as { default_branch?: string; permissions?: { push?: boolean; admin?: boolean } };
  if (j.permissions && !j.permissions.push && !j.permissions.admin) throw new OpError('令牌没有写这个仓库的权限');
  return cfg.branch || j.default_branch || 'main';
}

async function shaOf(cfg: GitConfig, token: string, path: string, net: NetDeps): Promise<string | null> {
  const r = await req(cfg, token, 'GET', `/repos/${cfg.repo}/contents/${encPath(path)}`, null, net, { ref: cfg.branch });
  if (r.status === 404) return null;
  if (!r.ok) throw fail(r, '读取文件');
  const j = (await r.json()) as { sha?: string } | unknown[];
  return Array.isArray(j) ? null : (j.sha ?? null);
}

/** 写入（新建或覆盖）文件 */
export async function putRepoFile(cfg: GitConfig, token: string, path: string, content: string, message: string, net: NetDeps = {}) {
  const sha = await shaOf(cfg, token, path, net);
  const body = { message, content: b64(content), branch: cfg.branch, ...(sha ? { sha } : {}) };
  // Gitee 新建用 POST、更新用 PUT；GitHub 都用 PUT
  const method = cfg.host === 'gitee' && !sha ? 'POST' : 'PUT';
  const r = await req(cfg, token, method, `/repos/${cfg.repo}/contents/${encPath(path)}`, body, net);
  if (!r.ok) throw fail(r, '写入仓库');
}

/** 删除文件；已经不在了也算成功 */
export async function deleteRepoFile(cfg: GitConfig, token: string, path: string, message: string, net: NetDeps = {}) {
  const sha = await shaOf(cfg, token, path, net);
  if (!sha) return;
  const r =
    cfg.host === 'github'
      ? await req(cfg, token, 'DELETE', `/repos/${cfg.repo}/contents/${encPath(path)}`, { message, sha, branch: cfg.branch }, net)
      : await req(cfg, token, 'DELETE', `/repos/${cfg.repo}/contents/${encPath(path)}`, null, net, { message, sha, branch: cfg.branch });
  if (!r.ok && r.status !== 404) throw fail(r, '删除文件');
}
