import type { MouseEvent } from 'react';
import { t } from '../i18n';

/**
 * 产品标识与切换：左上角突出当前产品（MeshWiki / MeshChat），旁边是另一个产品的跳转链接。
 * 两个产品共用账号；颜色取页面风格的主色。
 */
export type Product = 'wiki' | 'chat';
export const PRODUCT_NAME: Record<Product, string> = { wiki: 'MeshWiki', chat: 'MeshChat' };

/** 产品图标：MeshWiki 为相连的知识节点，MeshChat 为对话气泡 */
export function ProductMark({ product, size = 26, plain = false }: { product: Product; size?: number; plain?: boolean }) {
  const glyph =
    product === 'wiki' ? (
      <>
        <path d="M7 8.5 12 6l5 2.5M7 8.5v7l5 2.5 5-2.5v-7M12 11v7M7 8.5l5 2.5 5-2.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" />
      </>
    ) : (
      <>
        <path d="M5.5 7.8C5.5 6.8 6.3 6 7.3 6h9.4c1 0 1.8.8 1.8 1.8v6.4c0 1-.8 1.8-1.8 1.8H11l-3.6 2.7V16h-.1c-1 0-1.8-.8-1.8-1.8z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
        <circle cx="9.3" cy="11" r="1" fill="currentColor" />
        <circle cx="12" cy="11" r="1" fill="currentColor" />
        <circle cx="14.7" cy="11" r="1" fill="currentColor" />
      </>
    );
  if (plain)
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" style={{ flexShrink: 0 }}>
        {glyph}
      </svg>
    );
  return (
    <span
      aria-hidden="true"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.28),
        color: '#fff',
        background: 'linear-gradient(135deg, var(--color-sky-500, #3b82f6), var(--color-sky-700, #1d4ed8))',
        boxShadow: '0 1px 2px rgb(0 0 0 / 0.12), inset 0 1px 0 rgb(255 255 255 / 0.18)',
      }}
    >
      <svg viewBox="0 0 24 24" width={size * 0.78} height={size * 0.78}>
        {glyph}
      </svg>
    </span>
  );
}

export interface ProductBrandProps {
  current: Product;
  /** 点击当前产品名称回到首页 */
  homeHref?: string;
  /** 产品名后的页面说明（如“知识库”），窄屏隐藏 */
  suffix?: string;
  /** 另一个产品的入口（链接或点击处理）；不传则不显示 */
  other?: { href?: string; onClick?: (e: MouseEvent) => void; newTab?: boolean };
  /** 紧凑：图标小一号，另一个产品的入口去掉分隔线与箭头（扩展侧边栏、MeshChat 群列表等窄的地方） */
  compact?: boolean;
}

export function ProductBrand({ current, homeHref, suffix, other, compact = false }: ProductBrandProps) {
  const o: Product = current === 'wiki' ? 'chat' : 'wiki';
  const name = (
    <>
      <ProductMark product={current} size={compact ? 22 : 26} />
      <span className={`font-semibold tracking-tight whitespace-nowrap text-zinc-900 dark:text-zinc-50 ${compact ? 'text-[15px]' : 'text-base'}`}>{PRODUCT_NAME[current]}</span>
      {suffix ? <span className="hidden text-sm whitespace-nowrap text-zinc-400 sm:inline dark:text-zinc-500">{suffix}</span> : null}
    </>
  );
  return (
    <div className={`flex min-w-0 shrink-0 items-center ${compact ? 'gap-2' : 'gap-2.5'}`}>
      {homeHref ? (
        <a href={homeHref} className="flex min-w-0 items-center gap-2">
          {name}
        </a>
      ) : (
        <span className="flex min-w-0 items-center gap-2">{name}</span>
      )}
      {other ? (
        <>
          {compact ? null : <span aria-hidden="true" className="h-4 w-px bg-zinc-200 dark:bg-zinc-700" />}
          <a
            href={other.href ?? '#'}
            onClick={other.onClick}
            {...(other.newTab ? { target: '_blank', rel: 'noreferrer' } : {})}
            title={t`切换到 ${PRODUCT_NAME[o]}（共用账号）`}
            className="flex items-center gap-1 rounded-full border border-zinc-200 px-2 py-0.5 text-xs whitespace-nowrap text-zinc-500 hover:border-sky-300 hover:bg-sky-50 hover:text-sky-700 dark:border-zinc-700 dark:text-zinc-400 dark:hover:border-sky-800 dark:hover:bg-sky-950/40 dark:hover:text-sky-300"
          >
            <ProductMark product={o} size={14} plain />
            {PRODUCT_NAME[o]}
            {compact ? null : (
              <span aria-hidden="true" className="opacity-60">
                ↗
              </span>
            )}
          </a>
        </>
      ) : null}
    </div>
  );
}
