/* @idcu/core-text-decode —— 字节 → 文本：BOM 探测 + UTF-8/UTF-16/GBK 回落（零依赖）
 * UMD-lite：Node CJS 走 module.exports，浏览器/ESM 走 globalThis.__idcuTextDecode。
 *
 * 为什么需要它：CSV/TXT 不能假定 UTF-8。Excel 中文导出多为 GBK，强行按 UTF-8 解码会整表乱码
 * 且没有提示；PDF 文本流还常见 UTF-16BE。这里的顺序是「先看 BOM，再严格试 UTF-8，最后回落」，
 * 并把实际用了哪种编码、是否回落都返回给调用方，由它决定提示还是拒绝。
 * 平台能力（TextDecoder）可注入，便于在非浏览器/受限运行时与测试里固定行为。 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.__idcuTextDecode = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const BOMS = [
    { bytes: [0xEF, 0xBB, 0xBF], encoding: 'utf-8', length: 3 },
    { bytes: [0xFF, 0xFE], encoding: 'utf-16le', length: 2 },
    { bytes: [0xFE, 0xFF], encoding: 'utf-16be', length: 2 }
  ];

  function asU8(bytes) {
    if (bytes instanceof Uint8Array) return bytes;
    if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
    if (bytes && bytes.buffer instanceof ArrayBuffer) {
      return new Uint8Array(bytes.buffer, bytes.byteOffset || 0, bytes.byteLength);
    }
    if (Array.isArray(bytes)) return new Uint8Array(bytes);
    return new Uint8Array(0);
  }

  /** 头部 BOM → `{encoding, length}`；无 BOM 返回 null（length 是要跳过的字节数） */
  function detectBom(bytes) {
    const u8 = asU8(bytes);
    for (const bom of BOMS) {
      if (u8.length < bom.bytes.length) continue;
      let hit = true;
      for (let i = 0; i < bom.bytes.length; i += 1) {
        if (u8[i] !== bom.bytes[i]) { hit = false; break; }
      }
      if (hit) return { encoding: bom.encoding, length: bom.length };
    }
    return null;
  }

  function resolveDecoder(options) {
    const TD = (options && options.TextDecoder) || globalThis.TextDecoder;
    if (typeof TD !== 'function') {
      throw new Error('@idcu/core-text-decode: 当前环境缺少 TextDecoder，请通过 options.TextDecoder 注入');
    }
    return TD;
  }

  /**
   * 字节 → 文本。
   * @param {Uint8Array|ArrayBuffer|ArrayLike<number>} bytes
   * @param {{TextDecoder?: Function, encodings?: string[]}} [options]
   *        encodings 是回落的候选顺序，默认 `['gbk']`；显式传 `[]` 表示不允许回落。
   * @returns {{text: string, encoding: string, fallback: boolean, bom: string}}
   *          bom 为识别到的字节序标记（无则空串）；fallback=true 表示用了非 UTF-8 的回落编码。
   */
  function decodeText(bytes, options) {
    const o = options || {};
    const TD = resolveDecoder(o);
    const u8 = asU8(bytes);
    const fallbacks = Array.isArray(o.encodings) ? o.encodings : ['gbk'];

    const bom = detectBom(u8);
    if (bom) {
      /* BOM 已经决定了编码，不再猜：UTF-16 的 BOM 必须整段解（TextDecoder 自己会吞掉 BOM） */
      const body = bom.encoding === 'utf-8' ? u8.subarray(bom.length) : u8;
      return {
        text: new TD(bom.encoding).decode(body),
        encoding: bom.encoding,
        fallback: bom.encoding !== 'utf-8',
        bom: bom.encoding
      };
    }

    try {
      return { text: new TD('utf-8', { fatal: true }).decode(u8), encoding: 'utf-8', fallback: false, bom: '' };
    } catch (e) { /* 非法 UTF-8 序列 → 进入回落候选 */ }

    for (const label of fallbacks) {
      try {
        return { text: new TD(label).decode(u8), encoding: label, fallback: true, bom: '' };
      } catch (e) { /* 该编码不受支持（例如无 ICU 的运行时）→ 试下一个 */ }
    }

    /* 全部失败：用非严格 UTF-8 兜底出文本（替换字符），并明确标记为回落 */
    return { text: new TD('utf-8').decode(u8), encoding: 'utf-8', fallback: true, bom: '' };
  }

  return { BOMS, asU8, detectBom, decodeText };
});
