import { normalizeClaude } from '../normalize/claude';
import type { SiteAdapter } from './types';

async function orgId(): Promise<string> {
  const fromCookie = document.cookie.match(/(?:^|;\s*)lastActiveOrg=([^;]+)/)?.[1];
  if (fromCookie) return decodeURIComponent(fromCookie);
  const r = await fetch('/api/organizations', { credentials: 'include' });
  if (!r.ok) throw new Error(`organizations HTTP ${r.status}`);
  const orgs: any[] = await r.json();
  const org = orgs.find((o) => (o.capabilities ?? []).includes('chat')) ?? orgs[0];
  if (!org?.uuid) throw new Error('no organization found');
  return org.uuid;
}

export const claudeAdapter: SiteAdapter = {
  platform: 'claude',
  match: (u) => u.hostname === 'claude.ai',
  conversationId: (u) => u.pathname.match(/\/chat\/([0-9a-f-]{36})/i)?.[1] ?? null,
  isTemporary: (u) => u.searchParams.has('incognito'),

  async fetchConversation(id) {
    const org = await orgId();
    const r = await fetch(
      `/api/organizations/${org}/chat_conversations/${id}?tree=True&rendering_mode=messages&render_all_tools=true`,
      { credentials: 'include' },
    );
    if (!r.ok) throw new Error(`conversation HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const raw = await r.json();
    return { conversation: normalizeClaude(raw, id), raw };
  },

  dom: {
    turnSelectors: ['[data-testid="user-message"], .font-claude-response, .font-claude-message, [data-is-streaming]'],
    role: (el) => (el.matches('[data-testid="user-message"]') ? 'user' : 'assistant'),
    id: () => null,
    content: (el) => el,
  },
  completion: {
    streamingSelectors: ['[data-is-streaming="true"]', 'button[aria-label="Stop response"]', 'button[aria-label*="Stop"]'],
    actionBarSelectors: ['[data-testid="action-bar-copy"]', 'button[aria-label="Copy"]'],
  },
};
