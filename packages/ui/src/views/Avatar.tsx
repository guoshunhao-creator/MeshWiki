import { useState, type CSSProperties } from 'react';
import { avatarUrl, type PlanTier } from '@meshwiki/schema';
import { t } from '../i18n';
/**
 * 圆形头像（登录后显示名称首字，颜色由账号 ID 决定、固定不变；未登录为醒目的蓝色人形，提示可登录）。
 * 扩展侧边栏、知识库与云端网页共用。颜色用内联样式：不依赖各页面 Tailwind 的扫描范围，任何页面都能正确显示。
 */
const COLORS = ['#0284c7', '#059669', '#7c3aed', '#e11d48', '#d97706', '#0d9488', '#4f46e5', '#c026d3'];
const GUEST = '#0ea5e9';

function colorOf(seed: string) {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return COLORS[h % COLORS.length]!;
}

/** 名称首字：中文取第一个字，英文取首字母大写 */
export function initialOf(name: string) {
  const ch = Array.from(name.trim())[0] ?? '?';
  return ch.toUpperCase();
}

const base = { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, borderRadius: '9999px', color: '#fff', userSelect: 'none' } as const;

/** 套餐角标的底色：FREE 灰、PRO 主色（随页面风格）、ULTRA / MAX 金色 */
const TIER_BG: Record<PlanTier, string> = {
  free: '#a1a1aa',
  pro: 'var(--color-sky-600, #0284c7)',
  ultra: 'linear-gradient(90deg,#f59e0b,#f97316)',
  max: 'linear-gradient(90deg,#f59e0b,#f43f5e)',
};

/**
 * 头像右下角的套餐角标（FREE / PRO / ULTRA / MAX）：放在 position: relative 的容器里；size 为所在头像的边长。
 * 用户自己的头像（各端顶栏、账号页）和 MeshChat 聊天里成员的头像共用。
 */
export function TierBadge({ tier, size = 28 }: { tier: PlanTier; size?: number }) {
  const font = Math.min(13, Math.max(7, Math.round(size * 0.24)));
  const style: CSSProperties = {
    position: 'absolute',
    right: -Math.round(font * 0.6),
    bottom: -Math.round(font * 0.35),
    padding: `0 ${Math.max(2, Math.round(font * 0.35))}px`,
    borderRadius: Math.max(3, Math.round(font * 0.4)),
    background: TIER_BG[tier],
    color: '#fff',
    fontSize: font,
    lineHeight: `${Math.round(font * 1.35)}px`,
    fontWeight: 700,
    letterSpacing: '0.02em',
    boxShadow: '0 0 0 1.5px var(--mw-badge-ring, #fff)',
    pointerEvents: 'none',
    whiteSpace: 'nowrap',
  };
  return (
    <span style={style} aria-hidden="true">
      {tier.toUpperCase()}
    </span>
  );
}

/** 账号设置的头像图片（上传的照片或预设插画）；加载失败（如扩展里取不到服务器图片）时退回首字头像 */
function AvatarImg({ src, account, size }: { src: string; account: AvatarAccount; size: number }) {
  const [bad, setBad] = useState(false);
  if (bad) return <Avatar account={{ ...account, avatar: null }} size={size} />;
  return <img src={src} alt="" width={size} height={size} draggable={false} onError={() => setBad(true)} style={{ width: size, height: size, flexShrink: 0, borderRadius: '9999px', objectFit: 'cover', display: 'block', background: '#e4e4e7' }} />;
}

type AvatarAccount = { id: string; display_name: string; email?: string; avatar?: string | null };

/** tier：显示套餐角标（只给用户自己的头像传）；account.avatar：账号设置的头像 */
export function Avatar({ account, size = 28, tier }: { account: AvatarAccount | null; size?: number; tier?: PlanTier | null }) {
  if (account && tier)
    return (
      <span style={{ position: 'relative', display: 'inline-flex', flexShrink: 0 }} title={tier.toUpperCase()}>
        <Avatar account={account} size={size} />
        <TierBadge tier={tier} size={size} />
      </span>
    );
  if (!account)
    return (
      <span style={{ ...base, width: size, height: size, background: GUEST, boxShadow: '0 0 0 2px rgba(14,165,233,0.25)' }} aria-label={t('未登录')}>
        <svg viewBox="0 0 24 24" width={size * 0.62} height={size * 0.62} aria-hidden="true" fill="currentColor">
          <circle cx="12" cy="8" r="4" />
          <path d="M4 20c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5z" />
        </svg>
      </span>
    );
  const src = avatarUrl(account.avatar);
  if (src) return <AvatarImg key={src} src={src} account={account} size={size} />;
  return (
    <span style={{ ...base, width: size, height: size, background: colorOf(account.id), fontSize: Math.round(size * 0.45), fontWeight: 600, lineHeight: 1 }}>
      {initialOf(account.display_name || account.email || '?')}
    </span>
  );
}
