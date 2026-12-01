/* @idcu/core-units —— 量纲后缀格式化：字节数 / 时长（零依赖）
 * UMD-lite：Node CJS 走 module.exports，浏览器/ESM 走 globalThis.__idcuUnits。
 *
 * 为什么不是"一个 formatBytes 就够"：三个上游项目的同名字段各有自己的位数与最大单位
 * （见 BYTE_PRESETS），直接统一会改掉用户已见过的文案。这里把差异收进预设，
 * 默认值取"最保守"的一种，调用方按需覆盖。 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.__idcuUnits = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const KB = 1024;
  const MB = 1024 * 1024;
  const GB = 1024 * 1024 * 1024;

  /* 三种上游形态：
   *   compact  —— 最多到 MB，KB 不保留小数，非有限值按 0 处理（qforge Helpers.formatBytes）
   *   precise  —— 到 GB，KB 1 位 / MB·GB 2 位，非有限值显示 '-'（plotpin formatBytes）
   *   slim     —— 最多到 MB，KB·MB 各 1 位（pivoise scripts/ir-gc.js formatBytes） */
  const BYTE_PRESETS = {
    compact: { maxUnit: 'MB', kbDigits: 0, mbDigits: 1, gbDigits: 2, invalid: '0 B' },
    precise: { maxUnit: 'GB', kbDigits: 1, mbDigits: 2, gbDigits: 2, invalid: '-' },
    slim: { maxUnit: 'MB', kbDigits: 1, mbDigits: 1, gbDigits: 2, invalid: '0 B' }
  };
  const DEFAULT_BYTE_PRESET = 'compact';

  function pickByteOptions(options) {
    if (typeof options === 'string') return Object.assign({}, BYTE_PRESETS[DEFAULT_BYTE_PRESET], BYTE_PRESETS[options] || {});
    const base = BYTE_PRESETS[(options && options.preset) || DEFAULT_BYTE_PRESET] || BYTE_PRESETS[DEFAULT_BYTE_PRESET];
    return Object.assign({}, base, options || {});
  }

  /**
   * 字节数 → 人类可读。
   * 负数与 0 落在 `< 1024` 分支（沿用上游：`-1 B` / `0 B`）；只有非有限值走 `invalid`。
   * @param {number|string} value 字节数
   * @param {string|Object} [options] 预设名或覆盖项（maxUnit/kbDigits/mbDigits/gbDigits/invalid）
   */
  function formatBytes(value, options) {
    const o = pickByteOptions(options);
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n)) return o.invalid;
    if (n < KB) return n + ' B';
    if (n < MB) return (n / KB).toFixed(o.kbDigits) + ' KB';
    if (o.maxUnit !== 'GB' || n < GB) return (n / MB).toFixed(o.mbDigits) + ' MB';
    return (n / GB).toFixed(o.gbDigits) + ' GB';
  }

  /**
   * 毫秒 → `mm:ss`（默认）或 `h:mm:ss`（`hours: true` 且 ≥ 1 小时）。
   * 负值与非有限值按 0 处理；分钟位在带小时时补 2 位，与常见播放器/计时器文案一致。
   * @param {number} ms
   * @param {{hours?: boolean}} [options]
   */
  function formatDuration(ms, options) {
    const o = options || {};
    const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    if (o.hours && h > 0) return h + ':' + pad(m) + ':' + pad(s);
    return pad(h * 60 + m) + ':' + pad(s);
  }

  return { KB, MB, GB, BYTE_PRESETS, DEFAULT_BYTE_PRESET, pickByteOptions, formatBytes, formatDuration };
});
