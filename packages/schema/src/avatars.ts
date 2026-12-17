/**
 * 个人头像的地址与可选的预设头像（花草、山川等简笔插画）。
 * - 上传的头像：随机编号（字母数字），图片在服务器 `/v1/avatars/<编号>`；
 * - 预设头像：编号为 `p-<名字>`，图片是这里的 SVG，前端直接用 data: 地址显示，不用请求服务器。
 * 插画都是 64×64 的满版方图（显示时由外层裁成圆角或圆形）。
 */

export type AvatarGroup = 'scenery' | 'plants' | 'animals' | 'vehicles' | 'machines' | 'city' | 'food' | 'space' | 'hobby';
/** 分组（选择界面按这个顺序显示） */
export const AVATAR_GROUPS: { key: AvatarGroup; zh: string; en: string }[] = [
  { key: 'scenery', zh: '风景', en: 'Scenery' },
  { key: 'plants', zh: '花草', en: 'Plants' },
  { key: 'animals', zh: '动物', en: 'Animals' },
  { key: 'vehicles', zh: '交通', en: 'Vehicles' },
  { key: 'machines', zh: '机械', en: 'Machines' },
  { key: 'city', zh: '道路与建筑', en: 'Roads & buildings' },
  { key: 'food', zh: '美食', en: 'Food' },
  { key: 'space', zh: '太空', en: 'Space' },
  { key: 'hobby', zh: '运动与音乐', en: 'Sports & music' },
];

export interface AvatarPreset {
  key: string;
  group: AvatarGroup;
  zh: string;
  en: string;
  svg: string;
}

const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${body}</svg>`;
const sky = (id: string, a: string, b: string) => `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="64" height="64" fill="url(#${id})"/>`;
/** 五瓣花：中心 (cx, cy)，花瓣半径 r */
const petals = (cx: number, cy: number, r: number, fill: string, n = 5) =>
  Array.from({ length: n }, (_, i) => `<ellipse cx="${cx}" cy="${cy - r}" rx="${r * 0.62}" ry="${r}" fill="${fill}" transform="rotate(${(360 / n) * i} ${cx} ${cy})"/>`).join('');

/** 齿轮：圆心 (cx, cy)、半径 r、n 个齿，hole 为中心孔的颜色 */
const gear = (cx: number, cy: number, r: number, n: number, fill: string, hole: string) => {
  const w = r * 0.5;
  const h = r * 0.38;
  const teeth = Array.from({ length: n }, (_, i) => `<rect x="${cx - w / 2}" y="${cy - r - h + 1}" width="${w}" height="${h + 2}" rx="1" transform="rotate(${(360 / n) * i} ${cx} ${cy})"/>`).join('');
  return `<g fill="${fill}">${teeth}<circle cx="${cx}" cy="${cy}" r="${r}"/></g><circle cx="${cx}" cy="${cy}" r="${r * 0.38}" fill="${hole}"/>`;
};
/** 夜空里的星星（固定位置） */
const stars = () =>
  `<g fill="#fff">${[[8, 10, 1], [20, 56, 0.8], [54, 8, 1.1], [58, 50, 0.9], [12, 40, 0.7], [44, 58, 0.8], [26, 6, 0.7]].map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}"/>`).join('')}</g>`;
/** 城市夜景：一排楼，窗户按固定规律亮灯 */
const skyline = () => {
  const blds: [number, number, number, string][] = [[0, 30, 12, '#1e293b'], [11, 18, 11, '#334155'], [22, 28, 12, '#1e293b'], [33, 10, 10, '#334155'], [43, 24, 11, '#1e293b'], [54, 34, 10, '#334155']];
  let out = '';
  for (const [x, y, w, c] of blds) {
    out += `<rect x="${x}" y="${y}" width="${w}" height="${64 - y}" fill="${c}"/>`;
    for (let wy = y + 4; wy < 60; wy += 6)
      for (let wx = x + 2; wx + 3 <= x + w - 1; wx += 4) if ((wx * 7 + wy * 3) % 5 < 3) out += `<rect x="${wx}" y="${wy}" width="2" height="3" fill="#fde68a"/>`;
  }
  return out;
};
/** 宝塔：四层，每层塔身 + 翘角屋檐 */
const pagoda = () => {
  let out = '';
  [28, 22, 16, 10].forEach((w, i) => {
    const yb = 58 - i * 10;
    out += `<rect x="${32 - w / 2}" y="${yb - 6}" width="${w}" height="6" fill="#fde68a"/><rect x="${32 - w / 2 + 3}" y="${yb - 5}" width="2" height="4" fill="#92400e"/><rect x="${32 + w / 2 - 5}" y="${yb - 5}" width="2" height="4" fill="#92400e"/>`;
    out += `<path d="M${32 - w / 2 - 6} ${yb - 6}l4-4h${w + 4}l4 4q-2 1-4 0H${32 - w / 2 - 2}q-2 1-4 0z" fill="#b91c1c"/>`;
  });
  return out;
};

export const AVATAR_PRESETS: AvatarPreset[] = [
  {
    key: 'p-mountain',
    group: 'scenery',
    zh: '雪山',
    en: 'Mountains',
    svg: svg(
      `${sky('g', '#7dd3fc', '#e0f2fe')}<circle cx="47" cy="17" r="6" fill="#fde68a"/><path d="M-2 64 22 26l12 16 8-10 24 32z" fill="#64748b"/><path d="M22 26l-7 11 4-1 3 3 3-4 4 3z" fill="#fff"/><path d="M42 32l-5 6 3 0 2 2 2-2 3 1z" fill="#f1f5f9"/><path d="M-2 64 14 46l10 9 8-6 34 15z" fill="#334155"/>`,
    ),
  },
  {
    key: 'p-river',
    group: 'scenery',
    zh: '山川',
    en: 'River valley',
    svg: svg(
      `${sky('g', '#bae6fd', '#f0f9ff')}<path d="M0 40 16 22l12 14 10-10 26 18v20H0z" fill="#16a34a"/><path d="M0 46 20 34l14 10 30-8v28H0z" fill="#15803d"/><path d="M26 64c2-8 10-10 8-16s4-8 8-10c-6 3-12 5-12 10s-8 8-10 16z" fill="#38bdf8"/>`,
    ),
  },
  {
    key: 'p-sunset',
    group: 'scenery',
    zh: '日落',
    en: 'Sunset',
    svg: svg(
      `${sky('g', '#fb923c', '#fde68a')}<circle cx="32" cy="40" r="13" fill="#fff7ed" opacity=".9"/><rect y="40" width="64" height="24" fill="#0e7490"/><path d="M14 46h14M36 46h14M20 51h24M26 56h12" stroke="#fde68a" stroke-width="2" stroke-linecap="round" opacity=".8"/>`,
    ),
  },
  {
    key: 'p-sea',
    group: 'scenery',
    zh: '海浪',
    en: 'Waves',
    svg: svg(
      `${sky('g', '#38bdf8', '#e0f2fe')}<path d="M0 34c8-6 16-6 24 0s16 6 24 0 12-5 16-3v33H0z" fill="#0ea5e9"/><path d="M0 44c8-6 16-6 24 0s16 6 24 0 12-5 16-3v23H0z" fill="#0284c7"/><path d="M0 54c8-6 16-6 24 0s16 6 24 0 12-5 16-3v13H0z" fill="#075985"/>`,
    ),
  },
  {
    key: 'p-forest',
    group: 'scenery',
    zh: '森林',
    en: 'Forest',
    svg: svg(
      `${sky('g', '#d9f99d', '#f7fee7')}<path d="M14 12 4 34h6L2 50h24l-8-16h6z" fill="#15803d"/><path d="M34 6 22 30h7L19 50h30L39 30h7z" fill="#166534"/><path d="M52 16 44 34h5l-7 16h20l-7-16h5z" fill="#16a34a"/><rect x="12" y="50" width="4" height="8" fill="#78350f"/><rect x="32" y="50" width="4" height="8" fill="#78350f"/><rect x="50" y="50" width="4" height="8" fill="#78350f"/><rect y="58" width="64" height="6" fill="#65a30d"/>`,
    ),
  },
  {
    key: 'p-moon',
    group: 'scenery',
    zh: '月夜',
    en: 'Moonlit night',
    svg: svg(
      `${sky('g', '#1e1b4b', '#3730a3')}<circle cx="38" cy="24" r="12" fill="#fef3c7"/><circle cx="44" cy="20" r="11" fill="#28265f"/><g fill="#fff"><circle cx="12" cy="14" r="1.2"/><circle cx="22" cy="30" r="1"/><circle cx="54" cy="40" r="1.2"/><circle cx="16" cy="44" r=".9"/><circle cx="50" cy="10" r=".9"/></g><path d="M0 54 16 46l14 6 16-8 18 8v12H0z" fill="#111827"/>`,
    ),
  },
  {
    key: 'p-sakura',
    group: 'plants',
    zh: '樱花',
    en: 'Cherry blossom',
    svg: svg(`<rect width="64" height="64" fill="#fdf2f8"/>${petals(32, 32, 12, '#f9a8d4')}<circle cx="32" cy="32" r="5" fill="#ec4899"/><g fill="#fbcfe8">${petals(10, 54, 5, '#fbcfe8')}${petals(54, 10, 5, '#fbcfe8')}</g>`),
  },
  {
    key: 'p-sunflower',
    group: 'plants',
    zh: '向日葵',
    en: 'Sunflower',
    svg: svg(`<rect width="64" height="64" fill="#e0f2fe"/>${petals(32, 30, 13, '#facc15', 12)}<circle cx="32" cy="30" r="9" fill="#78350f"/><circle cx="32" cy="30" r="6" fill="#92400e"/><path d="M32 43v21" stroke="#16a34a" stroke-width="3"/><path d="M32 54c-6-1-10-5-11-9 5 0 9 3 11 9z" fill="#22c55e"/>`),
  },
  {
    key: 'p-tulip',
    group: 'plants',
    zh: '郁金香',
    en: 'Tulip',
    svg: svg(
      `<rect width="64" height="64" fill="#fef9c3"/><path d="M32 34v30" stroke="#16a34a" stroke-width="3"/><path d="M32 58c-10-2-16-10-16-18 8 2 14 8 16 18zM32 58c10-2 16-10 16-18-8 2-14 8-16 18z" fill="#22c55e"/><path d="M20 14l6 6 6-8 6 8 6-6v12c0 7-5 11-12 11s-12-4-12-11z" fill="#ef4444"/><path d="M32 12l6 8-6 17-6-17z" fill="#dc2626"/>`,
    ),
  },
  {
    key: 'p-leaf',
    group: 'plants',
    zh: '绿叶',
    en: 'Leaf',
    svg: svg(`<rect width="64" height="64" fill="#ecfccb"/><path d="M14 52C12 28 26 12 52 12c0 26-14 40-38 40z" fill="#22c55e"/><path d="M14 52 44 20M24 42h10M30 36V26M36 30h8" stroke="#dcfce7" stroke-width="2" stroke-linecap="round"/>`),
  },
  {
    key: 'p-bamboo',
    group: 'plants',
    zh: '竹子',
    en: 'Bamboo',
    svg: svg(
      `<rect width="64" height="64" fill="#f0fdf4"/><g fill="#4ade80"><rect x="16" y="0" width="7" height="64" rx="2"/><rect x="34" y="0" width="7" height="64" rx="2"/></g><g fill="#16a34a"><rect x="15" y="18" width="9" height="2"/><rect x="15" y="42" width="9" height="2"/><rect x="33" y="10" width="9" height="2"/><rect x="33" y="34" width="9" height="2"/><rect x="33" y="56" width="9" height="2"/></g><path d="M41 12c6-4 12-4 18-2-6 3-12 4-18 2zM41 36c5-5 11-6 17-5-5 4-11 6-17 5zM23 20c-5-5-11-6-17-5 5 4 11 6 17 5z" fill="#22c55e"/>`,
    ),
  },
  {
    key: 'p-cactus',
    group: 'plants',
    zh: '仙人掌',
    en: 'Cactus',
    svg: svg(
      `<rect width="64" height="64" fill="#ffedd5"/><path d="M26 54V18a6 6 0 0 1 12 0v36z" fill="#16a34a"/><path d="M26 38h-6a6 6 0 0 1-6-6v-6a3 3 0 0 1 6 0v6h6zM38 32h6v-8a3 3 0 0 1 6 0v8a6 6 0 0 1-6 6h-6z" fill="#22c55e"/><circle cx="32" cy="12" r="3" fill="#f472b6"/><path d="M18 52h28l-4 12H22z" fill="#c2410c"/>`,
    ),
  },
  {
    key: 'p-clouds',
    group: 'scenery',
    zh: '云朵',
    en: 'Clouds',
    svg: svg(`${sky('g', '#60a5fa', '#bfdbfe')}<g fill="#fff"><circle cx="22" cy="30" r="9"/><circle cx="34" cy="26" r="12"/><circle cx="46" cy="32" r="8"/><rect x="14" y="30" width="40" height="10" rx="5"/></g><g fill="#fff" opacity=".7"><circle cx="16" cy="50" r="5"/><circle cx="24" cy="48" r="7"/><rect x="10" y="48" width="22" height="7" rx="3.5"/></g>`),
  },
  {
    key: 'p-maple',
    group: 'plants',
    zh: '枫叶',
    en: 'Maple',
    svg: svg(
      `<rect width="64" height="64" fill="#fff7ed"/><path d="M32 8l5 10 7-3-2 11 10-2-5 8 7 4-12 3 2 7-10-5-2 10-2-10-10 5 2-7-12-3 7-4-5-8 10 2-2-11 7 3z" fill="#ea580c"/><path d="M32 30v26" stroke="#9a3412" stroke-width="2"/>`,
    ),
  },
  {
    key: 'p-lotus',
    group: 'plants',
    zh: '荷花',
    en: 'Lotus',
    svg: svg(
      `<rect width="64" height="64" fill="#ccfbf1"/><ellipse cx="32" cy="52" rx="26" ry="7" fill="#14b8a6"/><path d="M32 18c6 6 7 16 0 26-7-10-6-20 0-26z" fill="#f9a8d4"/><path d="M32 44c-10-2-16-10-16-18 8 0 14 8 16 18zM32 44c10-2 16-10 16-18-8 0-14 8-16 18z" fill="#f472b6"/><path d="M32 44c-14 0-22-6-24-12 10-2 18 4 24 12zM32 44c14 0 22-6 24-12-10-2-18 4-24 12z" fill="#ec4899"/>`,
    ),
  },
  {
    key: 'p-desert',
    group: 'scenery',
    zh: '沙丘',
    en: 'Dunes',
    svg: svg(`${sky('g', '#fdba74', '#fef3c7')}<circle cx="44" cy="20" r="7" fill="#fff7ed"/><path d="M0 44c12-8 24-8 36 0s20 6 28 2v18H0z" fill="#f59e0b"/><path d="M0 54c14-6 26-4 40 2s18 2 24-2v12H0z" fill="#d97706"/>`),
  },
  // ---- 动物 ----
  {
    key: 'p-cat',
    group: 'animals',
    zh: '猫',
    en: 'Cat',
    svg: svg(
      `<rect width="64" height="64" fill="#fde68a"/><path d="M14 32 16 9l15 13zM50 32 48 9 33 22z" fill="#ea580c"/><path d="M19 26l1-10 7 7zM45 26l-1-10-7 7z" fill="#fdba74"/><ellipse cx="32" cy="38" rx="20" ry="17" fill="#f97316"/><path d="M32 23v6M27 24l1 5M37 24l-1 5" stroke="#c2410c" stroke-width="2" stroke-linecap="round"/><ellipse cx="24.5" cy="37" rx="2.6" ry="3.6" fill="#1f2937"/><ellipse cx="39.5" cy="37" rx="2.6" ry="3.6" fill="#1f2937"/><path d="M29.5 43h5L32 46z" fill="#be185d"/><path d="M32 46v2M10 42l11 1.5M10 48l11-2M54 42l-11 1.5M54 48l-11-2" stroke="#7c2d12" stroke-width="1.2" stroke-linecap="round"/>`,
    ),
  },
  {
    key: 'p-dog',
    group: 'animals',
    zh: '狗',
    en: 'Dog',
    svg: svg(
      `<rect width="64" height="64" fill="#bfdbfe"/><ellipse cx="32" cy="36" rx="16" ry="17" fill="#d4a373"/><ellipse cx="15" cy="32" rx="6" ry="13" fill="#7f5539" transform="rotate(18 15 32)"/><ellipse cx="49" cy="32" rx="6" ry="13" fill="#7f5539" transform="rotate(-18 49 32)"/><ellipse cx="32" cy="45" rx="9" ry="7" fill="#fefae0"/><circle cx="25" cy="33" r="2.4" fill="#1f2937"/><circle cx="39" cy="33" r="2.4" fill="#1f2937"/><ellipse cx="32" cy="41" rx="3.6" ry="2.6" fill="#1f2937"/><path d="M32 43.5v3" stroke="#1f2937" stroke-width="1.4"/><path d="M29 47.5q3 6 6 0z" fill="#f43f5e"/>`,
    ),
  },
  {
    key: 'p-panda',
    group: 'animals',
    zh: '熊猫',
    en: 'Panda',
    svg: svg(
      `<rect width="64" height="64" fill="#bbf7d0"/><circle cx="16" cy="19" r="7.5" fill="#18181b"/><circle cx="48" cy="19" r="7.5" fill="#18181b"/><circle cx="32" cy="36" r="19" fill="#fff"/><ellipse cx="24" cy="34" rx="5" ry="6.5" fill="#18181b" transform="rotate(30 24 34)"/><ellipse cx="40" cy="34" rx="5" ry="6.5" fill="#18181b" transform="rotate(-30 40 34)"/><circle cx="25" cy="33" r="1.8" fill="#fff"/><circle cx="39" cy="33" r="1.8" fill="#fff"/><ellipse cx="32" cy="42" rx="3.2" ry="2.2" fill="#18181b"/><path d="M29 46q3 2.5 6 0" stroke="#18181b" stroke-width="1.5" fill="none" stroke-linecap="round"/>`,
    ),
  },
  {
    key: 'p-fox',
    group: 'animals',
    zh: '狐狸',
    en: 'Fox',
    svg: svg(
      `<rect width="64" height="64" fill="#ccfbf1"/><path d="M11 24 16 5l14 13zM53 24 48 5 34 18z" fill="#ea580c"/><path d="M15 19l2.5-9 7 7zM49 19l-2.5-9-7 7z" fill="#431407"/><path d="M9 22q23-9 46 0-3 22-23 36Q12 44 9 22z" fill="#f97316"/><path d="M9 22q4 20 23 36-3-12-10-18-9-6-13-18zM55 22q-4 20-23 36 3-12 10-18 9-6 13-18z" fill="#fff7ed"/><ellipse cx="24" cy="31" rx="2.3" ry="3.2" fill="#1f2937"/><ellipse cx="40" cy="31" rx="2.3" ry="3.2" fill="#1f2937"/><ellipse cx="32" cy="54" rx="3.2" ry="2.4" fill="#1f2937"/>`,
    ),
  },
  {
    key: 'p-rabbit',
    group: 'animals',
    zh: '兔子',
    en: 'Rabbit',
    svg: svg(
      `<rect width="64" height="64" fill="#fce7f3"/><ellipse cx="24" cy="17" rx="5.5" ry="15" fill="#fff" transform="rotate(-8 24 17)"/><ellipse cx="40" cy="17" rx="5.5" ry="15" fill="#fff" transform="rotate(8 40 17)"/><ellipse cx="24" cy="18" rx="2.5" ry="11" fill="#f9a8d4" transform="rotate(-8 24 18)"/><ellipse cx="40" cy="18" rx="2.5" ry="11" fill="#f9a8d4" transform="rotate(8 40 18)"/><circle cx="32" cy="42" r="16" fill="#fff"/><circle cx="26" cy="40" r="2.2" fill="#1f2937"/><circle cx="38" cy="40" r="2.2" fill="#1f2937"/><path d="M30 45h4l-2 2.5z" fill="#ec4899"/><circle cx="21.5" cy="46" r="3" fill="#fbcfe8"/><circle cx="42.5" cy="46" r="3" fill="#fbcfe8"/>`,
    ),
  },
  {
    key: 'p-penguin',
    group: 'animals',
    zh: '企鹅',
    en: 'Penguin',
    svg: svg(
      `<rect width="64" height="64" fill="#bae6fd"/><rect y="56" width="64" height="8" fill="#f0f9ff"/><ellipse cx="32" cy="36" rx="17" ry="22" fill="#1e293b"/><ellipse cx="32" cy="42" rx="12" ry="15" fill="#fff"/><ellipse cx="32" cy="27" rx="11" ry="7" fill="#fff"/><circle cx="27" cy="26" r="2.2" fill="#1e293b"/><circle cx="37" cy="26" r="2.2" fill="#1e293b"/><path d="M28 30h8l-4 4z" fill="#f59e0b"/><ellipse cx="25" cy="58" rx="5" ry="2.5" fill="#f59e0b"/><ellipse cx="39" cy="58" rx="5" ry="2.5" fill="#f59e0b"/>`,
    ),
  },
  {
    key: 'p-owl',
    group: 'animals',
    zh: '猫头鹰',
    en: 'Owl',
    svg: svg(
      `<rect width="64" height="64" fill="#312e81"/><circle cx="53" cy="11" r="5" fill="#fef3c7"/><rect x="4" y="57" width="56" height="4" rx="2" fill="#78350f"/><path d="M13 13l12 10-8 3zM51 13 39 23l8 3z" fill="#a16207"/><ellipse cx="32" cy="37" rx="18" ry="21" fill="#a16207"/><ellipse cx="32" cy="46" rx="11" ry="11" fill="#fde68a"/><circle cx="24" cy="31" r="8" fill="#fff"/><circle cx="40" cy="31" r="8" fill="#fff"/><circle cx="24" cy="31" r="4" fill="#1f2937"/><circle cx="40" cy="31" r="4" fill="#1f2937"/><path d="M30 37h4l-2 4z" fill="#f97316"/>`,
    ),
  },
  {
    key: 'p-fish',
    group: 'animals',
    zh: '小丑鱼',
    en: 'Clownfish',
    svg: svg(
      `<rect width="64" height="64" fill="#67e8f9"/><defs><clipPath id="c"><ellipse cx="30" cy="32" rx="20" ry="12"/></clipPath></defs><path d="M47 32l13-11v22z" fill="#f97316"/><ellipse cx="30" cy="32" rx="20" ry="12" fill="#f97316"/><g clip-path="url(#c)" stroke="#fff" fill="none"><path d="M21 18q-4 14 0 28M34 18q-4 14 0 28" stroke-width="5"/><path d="M46 18q-3 14 0 28" stroke-width="4"/></g><circle cx="15" cy="30" r="2.5" fill="#1f2937"/><g fill="#fff" opacity=".7"><circle cx="10" cy="14" r="2"/><circle cx="15" cy="8" r="1.4"/><circle cx="52" cy="52" r="2"/></g>`,
    ),
  },
  {
    key: 'p-whale',
    group: 'animals',
    zh: '鲸鱼',
    en: 'Whale',
    svg: svg(
      `<rect width="64" height="64" fill="#e0f2fe"/><rect y="40" width="64" height="24" fill="#0284c7"/><path d="M27 19q-2-6-7-8M27 19q2-6 7-8M27 19v-9" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" fill="none"/><path d="M6 36q2-14 24-14 14 0 20 9l7-6v15l-6-4q-6 11-22 11Q8 47 6 36z" fill="#2563eb"/><path d="M8 39q8 6 22 5 10-1 16-6-8 9-22 9Q12 47 8 39z" fill="#bfdbfe"/><circle cx="16" cy="32" r="2" fill="#0f172a"/><path d="M0 50q8-4 16 0t16 0 16 0 16 0v14H0z" fill="#0369a1"/>`,
    ),
  },
  {
    key: 'p-bird',
    group: 'animals',
    zh: '小鸟',
    en: 'Bird',
    svg: svg(
      `<rect width="64" height="64" fill="#fef3c7"/><path d="M4 52 60 46" stroke="#78350f" stroke-width="4" stroke-linecap="round"/><path d="M28 46l-2 4M34 46l1 4" stroke="#f59e0b" stroke-width="2" stroke-linecap="round"/><path d="M41 30l17-5-7 12z" fill="#1d4ed8"/><circle cx="30" cy="34" r="14" fill="#3b82f6"/><ellipse cx="28" cy="40" rx="9" ry="7" fill="#dbeafe"/><path d="M29 33q11-3 15 8-11 2-15-8z" fill="#1d4ed8"/><circle cx="23" cy="29" r="2.2" fill="#1f2937"/><path d="M17 31l-7 2.5 7 2.5z" fill="#f59e0b"/>`,
    ),
  },
  // ---- 交通 ----
  {
    key: 'p-car',
    group: 'vehicles',
    zh: '汽车',
    en: 'Car',
    svg: svg(
      `${sky('g', '#bae6fd', '#e0f2fe')}<rect y="50" width="64" height="14" fill="#52525b"/><path d="M2 57h8M18 57h8M34 57h8M50 57h8" stroke="#fde68a" stroke-width="1.5"/><path d="M5 45v-7q0-4 4-5l8-2 7-8q2-2 5-2h11q3 0 5 2l7 8 4 1q3 1 3 5v8z" fill="#ef4444"/><path d="M20 31l5-6.5h7V31zM35 24.5h5.5l5.5 6.5H35z" fill="#bae6fd"/><circle cx="17" cy="45" r="6" fill="#1f2937"/><circle cx="47" cy="45" r="6" fill="#1f2937"/><circle cx="17" cy="45" r="2.5" fill="#d4d4d8"/><circle cx="47" cy="45" r="2.5" fill="#d4d4d8"/><rect x="55" y="35" width="4" height="3" rx="1" fill="#fde68a"/>`,
    ),
  },
  {
    key: 'p-bus',
    group: 'vehicles',
    zh: '巴士',
    en: 'Bus',
    svg: svg(
      `<rect width="64" height="64" fill="#fef9c3"/><rect y="54" width="64" height="10" fill="#a1a1aa"/><rect x="5" y="13" width="54" height="37" rx="6" fill="#f59e0b"/><g fill="#e0f2fe"><rect x="9" y="18" width="10" height="12" rx="2"/><rect x="22" y="18" width="10" height="12" rx="2"/><rect x="35" y="18" width="10" height="12" rx="2"/><rect x="48" y="18" width="7" height="25" rx="2"/></g><rect x="5" y="35" width="42" height="3" fill="#fff"/><circle cx="17" cy="51" r="5.5" fill="#1f2937"/><circle cx="45" cy="51" r="5.5" fill="#1f2937"/><circle cx="17" cy="51" r="2.2" fill="#d4d4d8"/><circle cx="45" cy="51" r="2.2" fill="#d4d4d8"/>`,
    ),
  },
  {
    key: 'p-bike',
    group: 'vehicles',
    zh: '自行车',
    en: 'Bicycle',
    svg: svg(
      `<rect width="64" height="64" fill="#dcfce7"/><g fill="none" stroke="#1f2937" stroke-width="3"><circle cx="16" cy="42" r="10"/><circle cx="48" cy="42" r="10"/></g><g fill="none" stroke="#16a34a" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"><path d="M16 42h16l-5-18zM27 24h16L32 42M43 24l5 18M43 24l-2-6h5"/></g><path d="M22 22h9" stroke="#1f2937" stroke-width="3" stroke-linecap="round"/>`,
    ),
  },
  {
    key: 'p-train',
    group: 'vehicles',
    zh: '高铁',
    en: 'Train',
    svg: svg(
      `${sky('g', '#c7d2fe', '#eef2ff')}<path d="M14 52V24q0-15 18-15t18 15v28z" fill="#f8fafc" stroke="#94a3b8" stroke-width="1.5"/><path d="M18 27q0-11 14-11t14 11v6H18z" fill="#1e3a8a"/><rect x="14" y="38" width="36" height="4" fill="#ef4444"/><circle cx="21" cy="46" r="2.5" fill="#fde68a"/><circle cx="43" cy="46" r="2.5" fill="#fde68a"/><rect x="10" y="52" width="44" height="4" fill="#475569"/><path d="M18 56 9 64M46 56l9 8" stroke="#475569" stroke-width="3"/>`,
    ),
  },
  {
    key: 'p-plane',
    group: 'vehicles',
    zh: '飞机',
    en: 'Airplane',
    svg: svg(
      `${sky('g', '#38bdf8', '#e0f2fe')}<g fill="#fff"><circle cx="13" cy="52" r="6"/><circle cx="22" cy="49" r="8"/><circle cx="31" cy="53" r="5"/><rect x="7" y="52" width="29" height="6" rx="3"/></g><g transform="rotate(-35 32 28)"><path d="M30 28 21 9h5l13 19zM30 28l-9 19h5l13-19z" fill="#cbd5e1"/><ellipse cx="32" cy="28" rx="22" ry="4.5" fill="#f8fafc"/><path d="M13 28l-4-8h4l6 8z" fill="#ef4444"/><circle cx="50" cy="28" r="1.3" fill="#0ea5e9"/></g>`,
    ),
  },
  {
    key: 'p-boat',
    group: 'vehicles',
    zh: '帆船',
    en: 'Sailboat',
    svg: svg(
      `${sky('g', '#bae6fd', '#f0f9ff')}<path d="M32 7v39" stroke="#78350f" stroke-width="2"/><path d="M34 9l18 33H34z" fill="#fff" stroke="#cbd5e1"/><path d="M30 15 13 42h17z" fill="#f87171"/><path d="M9 46h46l-7 8H16z" fill="#1e40af"/><path d="M0 54q8-4 16 0t16 0 16 0 16 0v10H0z" fill="#0ea5e9"/>`,
    ),
  },
  // ---- 机械 ----
  {
    key: 'p-gear',
    group: 'machines',
    zh: '齿轮',
    en: 'Gears',
    svg: svg(`<rect width="64" height="64" fill="#e2e8f0"/>${gear(25, 27, 14, 8, '#475569', '#e2e8f0')}${gear(46, 46, 9, 7, '#f59e0b', '#e2e8f0')}`),
  },
  {
    key: 'p-robot',
    group: 'machines',
    zh: '机器人',
    en: 'Robot',
    svg: svg(
      `<rect width="64" height="64" fill="#ddd6fe"/><path d="M32 8v8" stroke="#6d28d9" stroke-width="2.5"/><circle cx="32" cy="7" r="3" fill="#f43f5e"/><rect x="20" y="48" width="24" height="16" rx="4" fill="#a78bfa"/><rect x="8" y="26" width="6" height="10" rx="2" fill="#6d28d9"/><rect x="50" y="26" width="6" height="10" rx="2" fill="#6d28d9"/><rect x="14" y="16" width="36" height="30" rx="8" fill="#e5e7eb" stroke="#6d28d9" stroke-width="2.5"/><circle cx="24" cy="29" r="5" fill="#0ea5e9"/><circle cx="40" cy="29" r="5" fill="#0ea5e9"/><circle cx="25.5" cy="27.5" r="1.6" fill="#fff"/><circle cx="41.5" cy="27.5" r="1.6" fill="#fff"/><rect x="22" y="37" width="20" height="5" rx="2" fill="#6d28d9"/><path d="M27 37v5M32 37v5M37 37v5" stroke="#e5e7eb" stroke-width="1.2"/>`,
    ),
  },
  {
    key: 'p-digger',
    group: 'machines',
    zh: '挖掘机',
    en: 'Excavator',
    svg: svg(
      `${sky('g', '#fde68a', '#fef9c3')}<rect y="54" width="64" height="10" fill="#a16207"/><path d="M33 34 45 15l4 3-11 18z" fill="#ca8a04"/><path d="M45 15l11 15-4 3-10-14z" fill="#ca8a04"/><path d="M52 31l9 3-3 10-10-5z" fill="#57534e"/><path d="M8 44V30h13l4-9h9v23z" fill="#f59e0b"/><path d="M24.5 29l3.5-6h4v6z" fill="#bae6fd"/><rect x="6" y="44" width="32" height="10" rx="5" fill="#1f2937"/><g fill="#71717a"><circle cx="11" cy="49" r="2.4"/><circle cx="22" cy="49" r="2.4"/><circle cx="33" cy="49" r="2.4"/></g>`,
    ),
  },
  {
    key: 'p-turbine',
    group: 'machines',
    zh: '风车',
    en: 'Wind turbine',
    svg: svg(
      `${sky('g', '#7dd3fc', '#e0f2fe')}<path d="M0 54q16-6 32-2t32 0v12H0z" fill="#4ade80"/><path d="M30 26h4l2 30h-8z" fill="#f8fafc"/><g fill="#f8fafc" stroke="#cbd5e1"><path d="M32 24 30 4h4z"/><path d="M32 24 30 4h4z" transform="rotate(120 32 24)"/><path d="M32 24 30 4h4z" transform="rotate(240 32 24)"/></g><circle cx="32" cy="24" r="3" fill="#94a3b8"/>`,
    ),
  },
  // ---- 道路与建筑 ----
  {
    key: 'p-road',
    group: 'city',
    zh: '公路',
    en: 'Road',
    svg: svg(
      `${sky('g', '#93c5fd', '#dbeafe')}<circle cx="48" cy="14" r="5" fill="#fef3c7"/><path d="M0 30l10-7 8 4 10-8 12 8 8-5 16 8z" fill="#64748b"/><rect y="30" width="64" height="34" fill="#86efac"/><path d="M29 30h6l21 34H8z" fill="#52525b"/><path d="M32 32v3M32 39v5M32 49v8" stroke="#fde68a" stroke-width="2"/>`,
    ),
  },
  {
    key: 'p-bridge',
    group: 'city',
    zh: '大桥',
    en: 'Bridge',
    svg: svg(
      `${sky('g', '#fdba74', '#fde68a')}<rect y="44" width="64" height="20" fill="#0284c7"/><path d="M0 50q8-3 16 0t16 0 16 0 16 0" stroke="#7dd3fc" stroke-width="1.5" fill="none"/><path d="M-4 38Q8 30 15 13Q31 40 47 13Q55 30 68 38" stroke="#b91c1c" stroke-width="1.6" fill="none"/><path d="M22 23v15M26 29v9M30 33v5M34 33v5M38 29v9M42 23v15M8 32v6M56 32v6" stroke="#b91c1c" stroke-width=".8"/><rect x="13" y="12" width="5" height="40" fill="#dc2626"/><rect x="45" y="12" width="5" height="40" fill="#dc2626"/><rect y="37" width="64" height="4" fill="#991b1b"/>`,
    ),
  },
  {
    key: 'p-city',
    group: 'city',
    zh: '城市',
    en: 'City',
    svg: svg(`${sky('g', '#1e3a8a', '#6366f1')}<circle cx="12" cy="12" r="4" fill="#fef3c7"/>${skyline()}`),
  },
  {
    key: 'p-house',
    group: 'city',
    zh: '小屋',
    en: 'House',
    svg: svg(
      `<rect width="64" height="64" fill="#dbeafe"/><rect y="54" width="64" height="10" fill="#86efac"/><rect x="40" y="14" width="6" height="14" fill="#78350f"/><path d="M7 33 32 12l25 21z" fill="#dc2626"/><rect x="14" y="31" width="36" height="23" fill="#fef3c7"/><rect x="28" y="40" width="9" height="14" rx="1" fill="#92400e"/><rect x="18" y="36" width="7" height="7" fill="#7dd3fc" stroke="#fff"/><rect x="40" y="36" width="7" height="7" fill="#7dd3fc" stroke="#fff"/>`,
    ),
  },
  {
    key: 'p-pagoda',
    group: 'city',
    zh: '宝塔',
    en: 'Pagoda',
    svg: svg(`${sky('g', '#fecaca', '#fff7ed')}<rect y="58" width="64" height="6" fill="#a8a29e"/><path d="M32 6v12" stroke="#92400e" stroke-width="2"/><circle cx="32" cy="7" r="2" fill="#f59e0b"/>${pagoda()}`),
  },
  {
    key: 'p-lighthouse',
    group: 'city',
    zh: '灯塔',
    en: 'Lighthouse',
    svg: svg(
      `${sky('g', '#0c4a6e', '#38bdf8')}<path d="M32 16 0 6v16zM32 16l32-10v16z" fill="#fde68a" opacity=".45"/><defs><clipPath id="t"><path d="M24 58l3-38h10l3 38z"/></clipPath></defs><path d="M24 58l3-38h10l3 38z" fill="#fff"/><g clip-path="url(#t)" fill="#ef4444"><rect x="20" y="26" width="24" height="7"/><rect x="20" y="40" width="24" height="7"/></g><rect x="25" y="11" width="14" height="9" rx="1" fill="#1f2937"/><rect x="28" y="13" width="8" height="5" fill="#fde68a"/><path d="M24 11q8-8 16 0z" fill="#ef4444"/><path d="M0 58q10-6 20-1t24 0 20-1v8H0z" fill="#475569"/>`,
    ),
  },
  {
    key: 'p-castle',
    group: 'city',
    zh: '城堡',
    en: 'Castle',
    svg: svg(
      `<rect width="64" height="64" fill="#e0f2fe"/><rect y="58" width="64" height="6" fill="#86efac"/><g fill="#cbd5e1"><rect x="20" y="30" width="24" height="28"/><rect x="20" y="26" width="5" height="5"/><rect x="29.5" y="26" width="5" height="5"/><rect x="39" y="26" width="5" height="5"/><rect x="7" y="22" width="14" height="36"/><rect x="43" y="22" width="14" height="36"/></g><path d="M5 22 14 6l9 16zM41 22l9-16 9 16z" fill="#3b82f6"/><path d="M50 6V0" stroke="#475569"/><path d="M50 0h7l-2 2 2 2h-7z" fill="#ef4444"/><path d="M27 58V47a5 5 0 0 1 10 0v11z" fill="#78350f"/><rect x="11" y="30" width="5" height="7" rx="2.5" fill="#334155"/><rect x="48" y="30" width="5" height="7" rx="2.5" fill="#334155"/>`,
    ),
  },
  // ---- 美食 ----
  {
    key: 'p-pizza',
    group: 'food',
    zh: '披萨',
    en: 'Pizza',
    svg: svg(
      `<rect width="64" height="64" fill="#fef3c7"/><path d="M9 15Q32 6 55 15L32 59z" fill="#fbbf24"/><path d="M9 15Q32 6 55 15l-2 5Q32 12 11 20z" fill="#b45309"/><g fill="#dc2626"><circle cx="24" cy="24" r="4"/><circle cx="39" cy="26" r="4"/><circle cx="31" cy="38" r="3.5"/><circle cx="33" cy="50" r="2.5"/></g><g fill="#16a34a"><circle cx="30" cy="27" r="1.3"/><circle cx="23" cy="32" r="1.3"/><circle cx="38" cy="34" r="1.3"/></g>`,
    ),
  },
  {
    key: 'p-burger',
    group: 'food',
    zh: '汉堡',
    en: 'Burger',
    svg: svg(
      `<rect width="64" height="64" fill="#fee2e2"/><path d="M10 30q0-17 22-17t22 17z" fill="#f59e0b"/><g fill="#fef3c7"><ellipse cx="24" cy="20" rx="1.5" ry="1"/><ellipse cx="33" cy="17" rx="1.5" ry="1"/><ellipse cx="41" cy="22" rx="1.5" ry="1"/><ellipse cx="30" cy="24" rx="1.5" ry="1"/></g><path d="M8 33q4-4 8 0t8 0 8 0 8 0 8 0 8 0v-3H8z" fill="#22c55e"/><path d="M10 34h44l-6 7-6-7z" fill="#facc15"/><rect x="9" y="35" width="46" height="8" rx="4" fill="#78350f"/><path d="M10 45h44v3q0 6-6 6H16q-6 0-6-6z" fill="#f59e0b"/>`,
    ),
  },
  {
    key: 'p-sushi',
    group: 'food',
    zh: '寿司',
    en: 'Sushi',
    svg: svg(
      `<rect width="64" height="64" fill="#f1f5f9"/><rect x="4" y="44" width="56" height="8" rx="2" fill="#78350f"/><ellipse cx="20" cy="38" rx="13" ry="7" fill="#fff"/><path d="M7 35q13-12 26 0-13 4-26 0z" fill="#fb923c"/><path d="M14 31l3 3M20 29l2 4M26 30l1 3" stroke="#fed7aa" stroke-width="1.4"/><circle cx="45" cy="36" r="10" fill="#1f2937"/><circle cx="45" cy="36" r="7.5" fill="#fff"/><circle cx="45" cy="36" r="3.5" fill="#f43f5e"/><circle cx="43" cy="38" r="1.5" fill="#22c55e"/>`,
    ),
  },
  {
    key: 'p-watermelon',
    group: 'food',
    zh: '西瓜',
    en: 'Watermelon',
    svg: svg(
      `<rect width="64" height="64" fill="#ecfccb"/><path d="M6 24a26 26 0 0 0 52 0z" fill="#15803d"/><path d="M10 24a22 22 0 0 0 44 0z" fill="#f0fdf4"/><path d="M12 24a20 20 0 0 0 40 0z" fill="#ef4444"/><g fill="#1f2937"><ellipse cx="22" cy="31" rx="1.2" ry="2"/><ellipse cx="32" cy="36" rx="1.2" ry="2"/><ellipse cx="42" cy="31" rx="1.2" ry="2"/><ellipse cx="27" cy="28" rx="1.2" ry="2"/><ellipse cx="37" cy="28" rx="1.2" ry="2"/></g>`,
    ),
  },
  {
    key: 'p-icecream',
    group: 'food',
    zh: '冰淇淋',
    en: 'Ice cream',
    svg: svg(
      `<rect width="64" height="64" fill="#e0f2fe"/><path d="M20 34h24L32 62z" fill="#f59e0b"/><path d="M23 38l15 14M29 36l12 11M35 36l-12 11M41 38 27 51" stroke="#b45309" stroke-width="1.2"/><circle cx="24" cy="32" r="8" fill="#f9a8d4"/><circle cx="40" cy="32" r="8" fill="#6ee7b7"/><circle cx="32" cy="22" r="9" fill="#fef3c7"/><circle cx="34" cy="12" r="3" fill="#dc2626"/><path d="M34 9q1-4 4-5" stroke="#16a34a" stroke-width="1.4" fill="none"/>`,
    ),
  },
  {
    key: 'p-coffee',
    group: 'food',
    zh: '咖啡',
    en: 'Coffee',
    svg: svg(
      `<rect width="64" height="64" fill="#fef3c7"/><path d="M24 16q-3-4 0-8M32 16q-3-4 0-8M40 16q-3-4 0-8" stroke="#a8a29e" stroke-width="2" fill="none" stroke-linecap="round"/><ellipse cx="32" cy="52" rx="24" ry="5" fill="#e7e5e4"/><path d="M46 28h4a7 7 0 0 1 0 14h-5" stroke="#fff" stroke-width="4" fill="none"/><path d="M12 22h36v16q0 13-13 13h-10Q12 51 12 38z" fill="#fff"/><ellipse cx="30" cy="22" rx="18" ry="4" fill="#92400e"/><path d="M30 25q-5-4-2-6 2-1 2 1 0-2 2-1 3 2-2 6z" fill="#fde68a"/>`,
    ),
  },
  {
    key: 'p-cake',
    group: 'food',
    zh: '蛋糕',
    en: 'Cake',
    svg: svg(
      `<rect width="64" height="64" fill="#fce7f3"/><ellipse cx="32" cy="54" rx="26" ry="5" fill="#fff"/><rect x="12" y="30" width="40" height="22" rx="3" fill="#fbcfe8"/><rect x="12" y="40" width="40" height="3" fill="#f472b6"/><path d="M12 33q0-3 3-3h34q3 0 3 3v2q-3 3-5 0t-5 0-5 0-5 0-5 0-5 0-5 0-5 0z" fill="#fff"/><g fill="#60a5fa"><rect x="21" y="18" width="3" height="12"/><rect x="40" y="18" width="3" height="12"/></g><rect x="30.5" y="16" width="3" height="14" fill="#facc15"/><g fill="#f97316"><path d="M22.5 12q3 3 0 5-3-2 0-5z"/><path d="M41.5 12q3 3 0 5-3-2 0-5z"/><path d="M32 10q3 3 0 5-3-2 0-5z"/></g>`,
    ),
  },
  {
    key: 'p-noodles',
    group: 'food',
    zh: '拉面',
    en: 'Ramen',
    svg: svg(
      `<rect width="64" height="64" fill="#fef9c3"/><path d="M44 4 30 30M52 6 34 30" stroke="#92400e" stroke-width="2.5" stroke-linecap="round"/><path d="M6 30h52q0 24-26 24T6 30z" fill="#dc2626"/><path d="M10 34q22 4 44 0" stroke="#fff" stroke-width="1.5" fill="none" opacity=".6"/><ellipse cx="32" cy="30" rx="26" ry="5" fill="#fde68a"/><path d="M14 30q4-4 8 0t8 0 8 0 8 0" stroke="#facc15" stroke-width="2" fill="none"/><ellipse cx="22" cy="29" rx="5" ry="3.5" fill="#fff"/><circle cx="22" cy="29" r="2" fill="#f59e0b"/><path d="M38 27l8-1-1 4-7 0z" fill="#be123c"/><path d="M48 28l4 1" stroke="#16a34a" stroke-width="2"/>`,
    ),
  },
  {
    key: 'p-dumpling',
    group: 'food',
    zh: '饺子',
    en: 'Dumplings',
    svg: svg(
      `<rect width="64" height="64" fill="#fdba74"/><ellipse cx="32" cy="44" rx="28" ry="10" fill="#fff" stroke="#2563eb" stroke-width="2"/><path d="M8 40q0-14 14-14t14 14q-14 4-28 0z" fill="#fefce8" stroke="#a8a29e" stroke-width="1.2"/><path d="M12 33l2 3M17 29l1 4M22 28v4M27 29l-1 4M32 33l-2 3" stroke="#a8a29e" stroke-width="1.3" stroke-linecap="round"/><path d="M28 42q0-14 14-14t14 14q-14 4-28 0z" fill="#fefce8" stroke="#a8a29e" stroke-width="1.2"/><path d="M32 35l2 3M37 31l1 4M42 30v4M47 31l-1 4M52 35l-2 3" stroke="#a8a29e" stroke-width="1.3" stroke-linecap="round"/>`,
    ),
  },
  {
    key: 'p-strawberry',
    group: 'food',
    zh: '草莓',
    en: 'Strawberry',
    svg: svg(
      `<rect width="64" height="64" fill="#dcfce7"/><path d="M14 24q18-8 36 0 0 18-18 34Q14 42 14 24z" fill="#ef4444"/><path d="M20 20l12 6 12-6-6 0 2-6-8 5-8-5 2 6z" fill="#16a34a"/><path d="M32 19v-7" stroke="#15803d" stroke-width="2.5" stroke-linecap="round"/><g fill="#fde68a"><ellipse cx="24" cy="30" rx="1" ry="1.6"/><ellipse cx="32" cy="32" rx="1" ry="1.6"/><ellipse cx="40" cy="30" rx="1" ry="1.6"/><ellipse cx="27" cy="39" rx="1" ry="1.6"/><ellipse cx="37" cy="39" rx="1" ry="1.6"/><ellipse cx="32" cy="47" rx="1" ry="1.6"/></g>`,
    ),
  },
  // ---- 太空 ----
  {
    key: 'p-planet',
    group: 'space',
    zh: '土星',
    en: 'Saturn',
    svg: svg(
      `<rect width="64" height="64" fill="#0f172a"/>${stars()}<g transform="rotate(-18 32 34)" fill="none" stroke="#fde68a" stroke-width="3"><path d="M5 34a27 7 0 0 1 54 0"/></g><circle cx="32" cy="34" r="14" fill="#f59e0b"/><path d="M19 30h26M19 38h26" stroke="#d97706" stroke-width="2.5"/><g transform="rotate(-18 32 34)" fill="none" stroke="#fde68a" stroke-width="3"><path d="M5 34a27 7 0 0 0 54 0"/></g>`,
    ),
  },
  {
    key: 'p-rocket',
    group: 'space',
    zh: '火箭',
    en: 'Rocket',
    svg: svg(
      `<rect width="64" height="64" fill="#1e1b4b"/>${stars()}<g transform="rotate(45 32 32)"><path d="M27 48q5 14 10 0z" fill="#f97316"/><path d="M29 48q3 8 6 0z" fill="#fde68a"/><path d="M24 38l-7 10h8zM40 38l7 10h-8z" fill="#ef4444"/><path d="M24 48V24q0-14 8-20 8 6 8 20v24z" fill="#f1f5f9"/><circle cx="32" cy="25" r="4.5" fill="#38bdf8" stroke="#94a3b8" stroke-width="1.5"/><path d="M26 14q6-4 12 0" stroke="#ef4444" stroke-width="3" fill="none"/></g>`,
    ),
  },
  {
    key: 'p-earth',
    group: 'space',
    zh: '地球',
    en: 'Earth',
    svg: svg(
      `<rect width="64" height="64" fill="#020617"/>${stars()}<defs><clipPath id="e"><circle cx="32" cy="32" r="21"/></clipPath></defs><circle cx="32" cy="32" r="21" fill="#2563eb"/><g clip-path="url(#e)" fill="#22c55e"><path d="M14 18q8-4 12 2t-2 10q-6 2-8 8-6-4-6-10t4-10z"/><path d="M34 14q10 0 14 6-2 4-8 4t-6 6q4 6 10 6t6 8q-6 8-12 6-2-8-6-10t-2-14q-2-6 4-12z"/></g><circle cx="32" cy="32" r="21" fill="none" stroke="#93c5fd" stroke-width="1.5" opacity=".6"/>`,
    ),
  },
  // ---- 运动与音乐 ----
  {
    key: 'p-basketball',
    group: 'hobby',
    zh: '篮球',
    en: 'Basketball',
    svg: svg(
      `<rect width="64" height="64" fill="#fff7ed"/><circle cx="32" cy="32" r="22" fill="#f97316"/><g fill="none" stroke="#7c2d12" stroke-width="2"><path d="M32 10v44M10 32h44"/><path d="M17 16q9 16 0 32M47 16q-9 16 0 32"/></g>`,
    ),
  },
  {
    key: 'p-soccer',
    group: 'hobby',
    zh: '足球',
    en: 'Soccer',
    svg: svg(
      `<rect width="64" height="64" fill="#bbf7d0"/><circle cx="32" cy="32" r="22" fill="#fff" stroke="#1f2937" stroke-width="2"/><path d="M32 23l8.5 6.2-3.2 10H26.7l-3.2-10z" fill="#1f2937"/><g stroke="#1f2937" stroke-width="2"><path d="M32 23V10.5M40.5 29.2l11.6-4M37.3 39.2l7.3 10.2M26.7 39.2l-7.3 10.2M23.5 29.2l-11.6-4"/></g><g fill="#1f2937"><path d="M27 10.6l5-0.6 5 .6-5 3.4z"/><path d="M51.7 22.6l1.5 4.8.2 5.2-3.4-4.6z"/><path d="M46.9 48.6l-3.4 3.8-4.4 2.6 2-5.2z"/><path d="M17.1 48.6l3.4 3.8 4.4 2.6-2-5.2z"/><path d="M12.3 22.6l-1.5 4.8-.2 5.2 3.4-4.6z"/></g>`,
    ),
  },
  {
    key: 'p-guitar',
    group: 'hobby',
    zh: '吉他',
    en: 'Guitar',
    svg: svg(
      `<rect width="64" height="64" fill="#fde68a"/><g transform="rotate(40 32 32)"><rect x="30" y="2" width="4" height="30" fill="#78350f"/><rect x="28" y="0" width="8" height="7" rx="1.5" fill="#451a03"/><circle cx="32" cy="38" r="10" fill="#c2410c"/><circle cx="32" cy="52" r="13" fill="#c2410c"/><circle cx="32" cy="40" r="4" fill="#431407"/><rect x="27" y="51" width="10" height="3" fill="#431407"/><path d="M31 8v44M33 8v44" stroke="#fef3c7" stroke-width=".5"/></g>`,
    ),
  },
  {
    key: 'p-gamepad',
    group: 'hobby',
    zh: '游戏手柄',
    en: 'Game controller',
    svg: svg(
      `<rect width="64" height="64" fill="#e0e7ff"/><path d="M18 20h28q10 0 12 14l2 12q1 8-6 8-4 0-8-6l-3-4H21l-3 4q-4 6-8 6-7 0-6-8l2-12q2-14 12-14z" fill="#4f46e5"/><path d="M15 28h4v-4h4v4h4v4h-4v4h-4v-4h-4z" fill="#e0e7ff"/><circle cx="44" cy="27" r="2.6" fill="#facc15"/><circle cx="50" cy="32" r="2.6" fill="#f43f5e"/><circle cx="38" cy="32" r="2.6" fill="#22c55e"/><circle cx="44" cy="37" r="2.6" fill="#38bdf8"/>`,
    ),
  },
  {
    key: 'p-music',
    group: 'hobby',
    zh: '音符',
    en: 'Music',
    svg: svg(`${sky('g', '#a855f7', '#ec4899')}<g fill="#fff"><path d="M24 14l24-6v30h-4V16l-16 4v24h-4z"/><ellipse cx="21" cy="45" rx="7" ry="5" transform="rotate(-20 21 45)"/><ellipse cx="41" cy="39" rx="7" ry="5" transform="rotate(-20 41 39)"/></g>`),
  },
];

const PRESETS = new Map(AVATAR_PRESETS.map((p) => [p.key, p]));
export const isAvatarPreset = (key: string) => PRESETS.has(key);
/** 上传头像的编号格式（服务器生成的随机编号） */
export const isAvatarUpload = (key: string) => /^[A-Za-z0-9_-]{8,40}$/.test(key);

const dataUrl = (s: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(s)}`;
/** 头像图片地址：预设为内嵌 SVG，上传的为服务器地址；编号无效时返回 null（显示首字头像） */
export function avatarUrl(key: string | null | undefined): string | null {
  if (!key) return null;
  const p = PRESETS.get(key);
  if (p) return dataUrl(p.svg);
  return isAvatarUpload(key) ? `/v1/avatars/${key}` : null;
}
