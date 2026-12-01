/* @idcu/core-units —— ESM 入口（读取 UMD 挂到 globalThis 的实现） */
import './core.js';

const U = globalThis.__idcuUnits;
if (!U) throw new Error('@idcu/core-units: core.js 未正确加载');

export const {
  KB, MB, GB, BYTE_PRESETS, DEFAULT_BYTE_PRESET, pickByteOptions, formatBytes, formatDuration
} = U;

export default U;
