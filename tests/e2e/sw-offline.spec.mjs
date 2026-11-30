/* D-10 Service Worker 离线契约（三种场景各一条判据）
   1) 预缓存失败且没有旧版本可留（首次安装）→ 页面必须出现常驻提示，不许静默降级成「没网就用不了」；
   2) 非导航请求离线未命中 → 拿到网络错误（Response.error），绝不返回 503 HTML；
   3) 网络优先回填只进独立运行时缓存，并按 80 条 LRU 淘汰，不挤掉预缓存的发行文件。 */
import { test, expect } from '@playwright/test';

test.skip(process.env.E2E_ENTRY === 'dist', '单文件发行版无 SW 预缓存输入，SW 用例仅覆盖源码入口');

const RT_CACHE = /^plotpin-v\d+-rt$/;
const SHELL_CACHE = /^plotpin-v\d+$/;

async function currentCaches(page) {
  return page.evaluate(async () => {
    const names = await caches.keys();
    const out = {};
    for (const n of names) out[n] = (await (await caches.open(n)).keys()).length;
    return out;
  });
}

test('D-10 预缓存失败：首次安装页面出现常驻提示（不静默降级）', async ({ page, context }) => {
  /* 拦掉一个预缓存输入：安装会带 1 个失败项；首次安装没有旧版本可留，浏览器仍会激活， */
  /* 所以 SW 必须主动告诉页面「离线缓存不完整」，而不是等用户断网时才发现打不开。 */
  await context.route('**/icon.svg', r => r.fulfill({ status: 404, body: 'missing' }));
  await page.goto('/index.html');
  await expect.poll(() => page.evaluate(() => typeof state)).toBe('object');

  const banner = page.locator('#precacheBanner');
  await expect(banner).toBeVisible({ timeout: 20000 });
  const info = await banner.evaluate(el => ({ text: el.textContent, degraded: el.dataset.degraded }));
  console.log('[D-10][banner] ' + JSON.stringify(info));
  expect(info.degraded).toBe('1');
  expect(info.text).toContain('离线缓存不完整');
  expect(info.text).toMatch(/\d+\/\d+/);

  /* 提示必须可关闭（常驻但不挡操作） */
  await page.click('#precacheAckBtn');
  await expect(banner).toHaveCount(0);
  await context.unroute('**/icon.svg');
});

test('D-10 非导航未命中：离线返回网络错误，不返回 HTML', async ({ page, context }) => {
  await page.goto('/tests/fixtures/sw-test.html');
  await page.evaluate(() => navigator.serviceWorker.register('/sw.js', { scope: '/' }));
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 20000 });

  await context.setOffline(true);
  const res = await page.evaluate(async () => {
    try {
      const r = await fetch('/never-cached-fetch.bin?probe=1', { cache: 'no-store' });
      return { resolved: true, status: r.status, type: r.type, ctype: r.headers.get('content-type') || '' };
    } catch (e) {
      return { resolved: false, error: String(e && e.name) };
    }
  });
  console.log('[D-10][asset-miss] ' + JSON.stringify(res));
  expect(res.resolved).toBe(false);
  expect(res.error).toBe('TypeError');

  /* 导航仍未命中缓存时给离线页（200 HTML），与非导航的「网络错误」形成对照 */
  const nav = await page.evaluate(async () => {
    const r = await fetch('/index.html');
    return { status: r.status, ctype: r.headers.get('content-type') || '' };
  });
  console.log('[D-10][nav-hit] ' + JSON.stringify(nav));
  expect(nav.status).toBe(200);
  await context.setOffline(false);
});

test('D-10 运行时回填：100 个资源后 ≤80 条，预缓存不被挤掉', async ({ page, context }) => {
  await context.route('**/gen/**', r => r.fulfill({ status: 200, contentType: 'text/plain', body: 'ok' }));
  await page.goto('/tests/fixtures/sw-test.html');
  await page.evaluate(() => navigator.serviceWorker.register('/sw.js', { scope: '/' }));
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 20000 });
  await expect.poll(async () => {
    const c = await currentCaches(page);
    return Object.keys(c).filter(n => SHELL_CACHE.test(n)).map(n => c[n]).sort()[0] || 0;
  }).toBeGreaterThan(10);
  const before = await currentCaches(page);

  const fetched = await page.evaluate(async () => {
    const urls = Array.from({ length: 100 }, (_, i) => `/gen/r${i}.txt`);
    const out = await Promise.all(urls.map(u => fetch(u, { cache: 'no-store' }).then(r => r.status).catch(() => 0)));
    return out.filter(s => s === 200).length;
  });
  expect(fetched).toBe(100);
  /* 回填是串行队列、写在响应之后，等队列排空再读快照（否则读到中途的数字） */
  await page.waitForTimeout(500);

  /* 先确认运行时缓存真的写了（-1 会让「≤80」假绿），再断言淘汰生效 */
  await expect.poll(async () => {
    const c = await currentCaches(page);
    const rt = Object.keys(c).find(n => RT_CACHE.test(n));
    return rt ? c[rt] : -1;
  }, { timeout: 20000 }).toBeGreaterThan(0);
  await expect.poll(async () => {
    const c = await currentCaches(page);
    const rt = Object.keys(c).find(n => RT_CACHE.test(n));
    return rt ? c[rt] : -1;
  }, { timeout: 20000 }).toBeLessThanOrEqual(80);

  const after = await currentCaches(page);
  console.log('[D-10][lru] ' + JSON.stringify({ before, after }));
  const shellBefore = Object.keys(before).filter(n => SHELL_CACHE.test(n)).map(n => before[n]).sort();
  const shellAfter = Object.keys(after).filter(n => SHELL_CACHE.test(n)).map(n => after[n]).sort();
  /* 预缓存清单条目数不能因为运行时 LRU 淘汰而下降 */
  expect(shellAfter).toEqual(shellBefore);
  expect(shellAfter[0]).toBeGreaterThan(10);
  await context.unroute('**/gen/**');
});
