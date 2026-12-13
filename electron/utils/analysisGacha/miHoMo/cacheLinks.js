/**
 * 米哈游游戏抽卡链接的通用缓存解析。
 *
 * 原神、崩铁、绝区零的抽卡页面都是 Chromium webview，链接会落在
 * `<游戏>_Data/webCaches/<版本>/Cache/Cache_Data/data_*` 里。
 * 这里提供与具体游戏无关的扫描逻辑，各游戏模块只负责：
 *  - 从日志里定位 `*_Data` 目录；
 *  - 传入自己的 game_biz 与接口路径规则。
 */
const fs = require('node:fs/promises');
const path = require('node:path');

const CACHE_FILE = /^(data_\d+|f_[\da-f]+)$/i;

/**
 * @typedef {object} CacheLinkOptions
 * @property {RegExp} biz game_biz 的匹配规则，如 /^hk4e_/
 * @property {RegExp} apiPath 接口路径的匹配规则
 */

/** 只接受米哈游 / HoYoVerse 官方域名，过滤缓存里的无关请求 */
function isMihoyoHost(host) {
  return /(^|\.)(mihoyo|hoyoverse)\.com$/.test(host);
}

/**
 * 从缓存内容中提取合法的抽卡链接。
 * @param {string} data
 * @param {CacheLinkOptions} options
 * @returns {URL[]}
 */
function extractGachaUrls(data, { biz, apiPath }) {
  const urls = [];
  for (const [value] of data.matchAll(/https:\/\/[\x21-\x7e]+/g)) {
    if (!value.includes('auth_appid=webview_gacha') || !value.includes('authkey=')) continue;
    try {
      const url = new URL(value);
      const params = url.searchParams;
      if (
        url.username ||
        url.password ||
        !isMihoyoHost(url.host) ||
        !biz.test(params.get('game_biz') || '') ||
        params.get('auth_appid') !== 'webview_gacha' ||
        !params.get('authkey') ||
        !apiPath.test(url.pathname)
      ) {
        continue;
      }
      url.hash = '';
      urls.push(url);
    } catch {
      // Chromium 缓存可能包含不完整的请求键。
    }
  }
  return urls;
}

/**
 * 找 `*_Data` 目录下最新 webCaches 版本的 Cache_Data。
 * @param {string} dataDirectory 如 .../GenshinImpact_Data
 * @returns {Promise<string>}
 */
async function findCacheDirectory(dataDirectory) {
  const root = path.join(dataDirectory, 'webCaches');
  const entries = await fs.readdir(root, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') throw new Error('未找到网页缓存。请在游戏中打开抽卡记录页面。');
    throw error;
  });
  const directories = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => {
        const directory = path.join(root, entry.name, 'Cache', 'Cache_Data');
        const stat = await fs.stat(path.dirname(directory)).catch(() => null);
        return { directory, modified: stat?.mtimeMs || 0 };
      }),
  );
  directories.sort(
    (a, b) => b.modified - a.modified || b.directory.localeCompare(a.directory, undefined, { numeric: true }),
  );
  if (!directories[0]?.modified) throw new Error('未找到抽卡缓存。请在游戏中打开抽卡记录页面。');
  return directories[0].directory;
}

/**
 * 扫描缓存目录里的所有缓存文件，按时间戳/接口代次/修改时间排序返回全部链接。
 * @param {string} directory Cache_Data
 * @param {CacheLinkOptions} options
 * @returns {Promise<URL[]>}
 */
async function findGachaUrls(directory, options) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile() && CACHE_FILE.test(entry.name));
  const candidates = [];
  let locked = false;
  for (const entry of files) {
    const file = path.join(directory, entry.name);
    try {
      const stat = await fs.stat(file);
      candidates.push(
        ...extractGachaUrls(await fs.readFile(file, 'latin1'), options).map((url) => ({
          url,
          modified: stat.mtimeMs,
        })),
      );
    } catch (error) {
      if (!['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      if (error.code !== 'ENOENT') locked = true;
    }
  }
  candidates.sort(
    (a, b) =>
      (Number(b.url.searchParams.get('timestamp')) || 0) - (Number(a.url.searchParams.get('timestamp')) || 0) ||
      Number(b.url.pathname.endsWith('V3')) - Number(a.url.pathname.endsWith('V3')) ||
      b.modified - a.modified,
  );
  if (candidates.length) return candidates.map((candidate) => candidate.url);
  throw new Error(
    locked
      ? '部分抽卡缓存正在使用。请重新打开抽卡记录后重试，或关闭游戏后刷新数据。'
      : '当前缓存中没有抽卡记录链接。请在游戏中打开抽卡记录页面后重试。',
  );
}

/**
 * 读日志文件末尾若干字节（日志可能很大，只需要最新的内容）。
 * @param {string} file
 * @param {number} [maxBytes]
 * @returns {Promise<string | null>} 文件不存在或不可读时返回 null
 */
async function readLogTail(file, maxBytes = 1024 * 1024) {
  let handle;
  try {
    handle = await fs.open(file);
    const { size } = await handle.stat();
    const buffer = Buffer.alloc(Math.min(size, maxBytes));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, size - buffer.length);
    return buffer.toString('utf8', 0, bytesRead);
  } catch (error) {
    if (['ENOENT', 'EACCES', 'EPERM', 'EBUSY'].includes(error.code)) return null;
    throw error;
  } finally {
    await handle?.close();
  }
}

module.exports = { extractGachaUrls, findCacheDirectory, findGachaUrls, readLogTail, isMihoyoHost };
