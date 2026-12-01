/* sw.js —— 托管（http/https）部署时的离线缓存层
 * file:// 双击模式本身就是完全离线的，浏览器不允许该协议注册 Service Worker，故不注册。
 * 缓存清单从 index.html 动态解析，新增脚本无需手工维护。
 * 版本策略：CACHE 名带版本号；activate 仅在新缓存完整时删除其他版本缓存。
 * 更新原子性：任一预缓存失败都不 skipWaiting、不删旧缓存，页面用 STATUS 查询失败项数。
 *
 * D-10 离线契约（四种场景各自的判据）：
 *   install 预缓存失败     → 不 skipWaiting（有旧版本时停在 waiting，旧版本继续服务）；
 *                            首次安装没有旧版本可留，浏览器仍会激活，所以**必须**主动
 *                            postMessage `PRECACHE_INCOMPLETE` 给页面，由页面给出常驻提示，
 *                            不允许静默降级为「没网就用不了」。
 *   非导航未命中（脚本/样式/图片/字体）→ 返回 `Response.error()`（网络错误），**绝不返回 HTML**：
 *                            返回 503 HTML 会让 <img>/<script> 拿到一段 HTML 当资源用，
 *                            错误被伪装成「资源损坏」，调用方无法按资源失败处理。
 *   同源 GET 网络优先    → 仅 `ok && type === 'basic'` 回填；运行时缓存独立（`-rt`），
 *                            按 CACHE_MAX_ENTRIES 条 LRU 淘汰，绝不挤掉预缓存的发行文件。
 *   导航请求            → cache-first + 后台更新（离线立即开；在线时静默刷新缓存里的 index.html），
 *                            未命中且离线时返回离线提示页（200），不是 503。
 */
const VERSION = '373';
const CACHE = 'plotpin-v' + VERSION;
/* 运行时回填单独一个缓存：与预缓存清单分开，LRU 淘汰不会误删发行文件 */
const RT_CACHE = CACHE + '-rt';
const CACHE_MAX_ENTRIES = 80;
const STAMP = 'x-cached-at';
const STATE_KEY = new URL('./__sw-precache.json', self.location.href).href;
const OFFLINE_HTML = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1"><title>PlotPin 离线</title>' +
  '<body style="font:15px/1.7 system-ui,sans-serif;padding:24px;color:#172033">' +
  '<h3 style="margin:0 0 8px">当前离线，且本机没有可用缓存</h3>' +
  '<p style="margin:0;color:#667085">联网打开一次 PlotPin 后即可离线使用。</p></body></html>';

let lastPrecache = { ok: 0, failed: 0, total: 0 };

/* 安装结果写入当前缓存条目，供下一次实例的 activate 判定（浏览器重启后全局变量会丢）。 */
async function remember(info) {
  const cache = await caches.open(CACHE);
  await cache.put(STATE_KEY, new Response(JSON.stringify(info), { headers: { 'Content-Type': 'application/json' } }));
}
async function recall() {
  try {
    const res = await (await caches.open(CACHE)).match(STATE_KEY);
    return res ? await res.json() : null;
  } catch (_) { return null; }
}

/* D-10：预缓存不完整时主动告知页面（含尚未被本 SW 控制的窗口）。
   degraded=true 表示没有旧版本可留、本次仍会激活——页面必须提示「离线时可能打不开」。 */
async function notifyIncomplete(info, degraded) {
  const msg = {
    type: 'PRECACHE_INCOMPLETE',
    version: VERSION,
    failed: info.failed,
    total: info.total,
    degraded: !!degraded
  };
  try {
    const clients = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
    clients.forEach(c => c.postMessage(msg));
  } catch (_) { /* 无窗口可通知时保持静默：STATUS 查询仍可拿到同一份结果 */ }
}

async function precache() {
  const cache = await caches.open(CACHE);
  const html = await (await fetch('./index.html', { cache: 'no-store' })).text();
  /* 属性引号写法与 scripts/check-sw.mjs 的指纹口径一致：双引号 / 单引号 / 无引号都认。
     只认双引号时，把 <script src='x.js'> 改成单引号会让运行时漏缓存，而校验脚本仍认为一致。 */
  const ATTR = /(?:\bsrc|\bhref)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+))/g;
  /* 只收「像路径」的值：单文件发行版把脚本内联进 index.html 后，这个正则会把压缩代码里的
     `a.href=...+x` 片段也当成资源（实测 13 条里 8 条是这种垃圾），预缓存必然失败、
     页面就会一直挂着「离线缓存不完整」。含空白/引号/括号/运算符/模板占位的一律丢弃。 */
  const PATHLIKE = /^[^\s"'`(){}+,;=$&|<>]+$/;
  const refs = [...html.matchAll(ATTR)].map(m => m[1] ?? m[2] ?? m[3])
    .filter(u => u && PATHLIKE.test(u) && !u.startsWith('#') && !u.startsWith('data:') && !/^[a-z]+:/i.test(u))
    .map(u => './' + u.replace(/^\.\//, ''));
  const urls = [...new Set(['./', './index.html', './manifest.webmanifest', './icon.svg', './css/style.css', ...refs])];
  /* 单个资源失败不阻断安装流程（Promise.allSettled），但会阻止本次激活（见 install）；
     失败计数写入缓存标记，页面可通过 STATUS 消息查询本次预缓存结果 */
  const results = await Promise.allSettled(urls.map(u => cache.add(u)));
  const failed = results.filter(r => r.status === 'rejected');
  lastPrecache = { ok: urls.length - failed.length, failed: failed.length, total: urls.length };
  await remember(lastPrecache);
  if (failed.length) {
    console.warn('[sw] 预缓存失败 ' + failed.length + '/' + urls.length + '：'
      + failed.map(r => (r.reason && r.reason.message) || r.reason).join('; '));
  }
  return lastPrecache;
}

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    /* 有旧版本 active 时本次不会激活（不 skipWaiting），旧版本继续服务 → degraded=false */
    const degraded = !self.registration.active;
    let info;
    try {
      info = await precache();
    } catch (err) {
      /* 连 index.html 都取不到：保持旧版本 active，等下一次更新；仍要告知页面 */
      console.warn('[sw] 预缓存整体失败，保留旧版本：' + ((err && err.message) || err));
      lastPrecache = { ok: 0, failed: 1, total: 1, degraded };
      await remember(lastPrecache);
      await notifyIncomplete(lastPrecache, degraded);
      return;
    }
    if (info.failed > 0) {
      console.warn('[sw] 预缓存失败 ' + info.failed + '/' + info.total + '，不激活新版本');
      /* 把 degraded 一并落盘：SW 重启后页面自检（STATUS）也能量出「没有旧版本可留」 */
      lastPrecache = Object.assign({}, info, { degraded });
      await remember(lastPrecache);
      await notifyIncomplete(info, degraded);
      return;
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const info = lastPrecache.total ? lastPrecache : await recall();
    const entries = (await (await caches.open(CACHE)).keys()).length;
    /* 只有「本次安装零失败」且「新缓存条目不少于清单数」才允许删旧缓存，
       否则保留旧版本缓存，离线能力不回退。 */
    if (info && info.failed === 0 && entries >= info.total) {
      const keys = await caches.keys();
      await Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)));
    } else {
      console.warn('[sw] 新缓存不完整，保留旧缓存：' + JSON.stringify(info || { entries }));
    }
    await self.clients.claim();
    /* 首次安装没有旧版本可留、浏览器照样激活 → 激活后再告知一次，已受控窗口一定能收到 */
    if (info && info.failed > 0) {
      await remember(Object.assign({}, info, { degraded: true }));
      await notifyIncomplete(info, true);
    }
  })());
});

self.addEventListener('message', e => {
  if (!e.data || e.data.type !== 'STATUS' || !e.source) return;
  /* 浏览器重启后 waiting/active 实例是新的，内存里的 lastPrecache 会归零：
     此时回读缓存里的安装记录，避免页面收到「0 失败」的错误结论。
     quiet=true 表示页面只是开机自检（不该因此提示「新版本可用」）。 */
  e.waitUntil((async () => {
    const info = lastPrecache.total ? lastPrecache : (await recall()) || lastPrecache;
    e.source.postMessage(Object.assign({ type: 'STATUS', version: VERSION, cache: CACHE, quiet: !!e.data.quiet }, info));
  })());
});

/** 运行时回填：只收 ok + basic（不缓存 opaque/错误响应），并按 LRU 淘汰到 CACHE_MAX_ENTRIES。
    写入串行化：并发 100 个请求时，各自读到的条目数都还不到上限，淘汰永远不触发；
    串成一条队列后每次写入都能看到上一个写入的结果，上限才是确定性的。 */
let rtQueue = Promise.resolve();
function enqueueRuntime(req, res) {
  const copy = res.clone();
  rtQueue = rtQueue.then(() => putRuntime(req, copy)).catch(() => {});
  return rtQueue;
}

async function putRuntime(req, res) {
  const cache = await caches.open(RT_CACHE);
  const headers = new Headers(res.headers);
  headers.set(STAMP, String(Date.now()));
  await cache.put(req, new Response(res.body, { status: res.status, statusText: res.statusText, headers }));
  const keys = await cache.keys();
  if (keys.length <= CACHE_MAX_ENTRIES) return;
  const stamped = await Promise.all(keys.map(async k => {
    const r = await cache.match(k);
    return { k, at: Number((r && r.headers.get(STAMP)) || 0) };
  }));
  stamped.sort((a, b) => a.at - b.at);
  await Promise.all(stamped.slice(0, stamped.length - CACHE_MAX_ENTRIES).map(x => cache.delete(x.k)));
}

/** 导航：cache-first + 后台更新；离线且无缓存时给离线页（200），不是 503 */
async function handleNavigate(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match('./index.html', { ignoreSearch: true });
  const network = fetch(req).then(res => {
    if (res && res.ok) cache.put('./index.html', res.clone()).catch(() => {});
    return res;
  });
  if (hit) {
    network.catch(() => {});           /* 后台更新失败不影响本次打开 */
    return hit;
  }
  try {
    return await network;
  } catch (_) {
    return new Response(OFFLINE_HTML, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
}

/** 非导航：网络优先；离线回退缓存；都没有则返回网络错误（绝不返回 HTML） */
async function handleAsset(req) {
  let res;
  try {
    res = await fetch(req);
  } catch (_) {
    const hit = await (await caches.open(RT_CACHE)).match(req) ||
      await (await caches.open(CACHE)).match(req);
    return hit || Response.error();
  }
  if (res && res.ok && res.type === 'basic') enqueueRuntime(req, res);
  return res;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  /* 只接管 http(s)：`blob:` 的 origin 会算出内层源（导出下载的 blob URL 因此「同源」），
     如果也 respondWith，浏览器拿到的就不再是 blob，下载会直接卡住——
     dist 入口 e2e 的 13 条导出用例就是被这个坑掉的。 */
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  e.respondWith(req.mode === 'navigate' ? handleNavigate(req) : handleAsset(req));
});
