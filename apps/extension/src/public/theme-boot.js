// 页面风格：显示前按保存的选择设置 <html data-theme> 与深色，避免先显示浅色再闪成深色（之后由 initTheme 接管）。
// 与服务器的 /theme-boot.js（apps/server/src/page.ts THEME_BOOT_JS）逻辑相同；扩展页面不能用内联脚本，所以是单独的文件。
(function () {
  try {
    var d = document.documentElement, s = localStorage, t = s.getItem('mw_theme'), m = s.getItem('mw_mode');
    if (['blue', 'ink', 'paper', 'teal'].indexOf(t) < 0) t = 'blue';
    if (m !== 'light' && m !== 'dark') m = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    d.setAttribute('data-theme', t);
    if (m === 'dark') d.classList.add('dark');
  } catch (e) {}
})();
