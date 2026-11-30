import { tapTool } from './toolbar.mjs';
/* B-15：移动端（真实 Chromium 移动模拟）—— 触控目标/安全区/基本操作（性能侧见 tests/perf/mobile.perf.mjs） */
import { test, expect } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
test.describe('移动视口基本操作', () => {
  test('安全区/触控目标/点选落点与侧栏开合', async ({ page }) => {
    await page.goto('/index.html');
    await expect(page.locator('#canvas')).toBeVisible();

    const meta = await page.evaluate(() => ({
      viewport: document.querySelector('meta[name="viewport"]')?.content || '',
      touchAction: getComputedStyle(document.getElementById('canvas')).touchAction,
      envSupported: CSS.supports('padding-bottom', 'env(safe-area-inset-bottom)')
    }));
    expect(meta.viewport).toContain('viewport-fit=cover');
    expect(meta.touchAction).toBe('none');       /* 画布手势由 Pointer Events 接管，浏览器不滚动 */
    expect(meta.envSupported).toBe(true);        /* 安全区表达式被解析（模拟器内取值为 0） */

    /* 触控目标：栏内组按钮与弹出组内工具均不小于 44×44 CSS px */
    await page.evaluate(() => openGroupFor('point'));
    for (const sel of ['[data-group-main="draw"]', '.tool-flyout .tool-btn[data-tool="point"]']) {
      const box = await page.locator(sel).boundingBox();
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }

    /* 侧栏开关：☰ 打开 → 点画布关闭 */
    await page.locator('#sidebarToggle').tap();
    await expect(page.locator('body')).toHaveClass(/sidebar-open/);
    await page.touchscreen.tap(30, 500);
    await expect(page.locator('body')).not.toHaveClass(/sidebar-open/);

    /* 触屏点选工具 + 轻触画布落点 */
    await tapTool(page, 'point');
    const cbox = await page.locator('#canvas').boundingBox();
    await page.touchscreen.tap(cbox.x + cbox.width / 2, cbox.y + cbox.height / 2);
    await expect.poll(() => page.evaluate(() => state.objects.length)).toBe(1);
    const pos = await page.evaluate(() => {
      const o = state.objects[0];
      return { x: +o.x.toFixed(2), y: +o.y.toFixed(2) };
    });
    console.log('[B-15][touch] firstObject=' + JSON.stringify(pos));
  });
});

/* 性能侧已迁到 tests/perf/mobile.perf.mjs（T-11）：功能 e2e 只保留触控/布局断言。 */