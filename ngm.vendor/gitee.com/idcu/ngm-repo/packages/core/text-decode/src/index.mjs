/* @idcu/core-text-decode —— ESM 入口（读取 UMD 挂到 globalThis 的实现） */
import './core.js';

const D = globalThis.__idcuTextDecode;
if (!D) throw new Error('@idcu/core-text-decode: core.js 未正确加载');

export const { BOMS, asU8, detectBom, decodeText } = D;

export default D;
