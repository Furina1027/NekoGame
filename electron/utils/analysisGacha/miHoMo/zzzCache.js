/**
 * 绝区零抽卡链接的本地缓存解析。
 *
 * 负责三件事：
 *  1. 定位游戏安装目录（优先 Player.log，其次游戏库里的 ZenlessZoneZero.exe）；
 *  2. 从 webCaches 的所有缓存文件里提取调频链接（新旧两代接口都认）；
 *  3. 从 Player.log 里提取最近一次打开的调频页面链接。
 *
 * 通用扫描逻辑在 cacheLinks.js，这里只保留绝区零特有的日志格式与路径。
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const {
  extractGachaUrls: extractCacheUrls,
  findCacheDirectory: findCacheData,
  findGachaUrls: findCacheUrls,
  readLogTail,
} = require('./cacheLinks');

const GAME_EXE = 'ZenlessZoneZero.exe';
const DATA_DIR = 'ZenlessZoneZero_Data';
const LOG_FILE = path.join('miHoYo', '绝区零', 'Player.log');
const API_HOSTS = {
  nap_cn: ['public-operation-common.mihoyo.com', 'public-operation-nap.mihoyo.com'],
  nap_global: ['public-operation-common.hoyoverse.com', 'public-operation-nap.hoyoverse.com'],
};
const CACHE_OPTIONS = {
  biz: /^nap_/,
  apiPath: /^\/common\/gacha_record\/api\/getGachaLog(V3)?$/,
};

/**
 * 找绝区零安装目录：Player.log 记录的 Unity 子系统路径优先，
 * 其次是游戏库里登记的 ZenlessZoneZero.exe。
 * @param {string[]} registeredPaths 游戏库中登记的可执行文件路径
 * @param {string} localLow C:\Users\<用户>\AppData\LocalLow
 * @returns {Promise<string>}
 */
async function findGameDirectory(registeredPaths, localLow) {
  const candidates = [];
  const log = await readLogTail(path.join(localLow, LOG_FILE), 128 * 1024);
  if (log) {
    const match = log.match(/Discovering subsystems at path (.+?)[\\/]ZenlessZoneZero_Data[\\/]UnitySubsystems/i);
    if (match) candidates.push(path.normalize(match[1]));
  }
  candidates.push(...registeredPaths.map((file) => path.dirname(file)));
  for (const directory of new Set(candidates)) {
    if (await fs.stat(path.join(directory, GAME_EXE)).then((stat) => stat.isFile(), () => false)) {
      return directory;
    }
  }
  throw new Error('找不到绝区零安装位置。请启动游戏，或在游戏库重新选择 ZenlessZoneZero.exe。');
}

/**
 * 从缓存内容中提取合法的调频链接。
 * @param {string} data
 * @returns {URL[]}
 */
function extractGachaUrls(data) {
  return extractCacheUrls(data, CACHE_OPTIONS);
}

/**
 * 从 Player.log 中提取最近一次打开的调频记录页面链接，并转换成 API 链接。
 * @param {string} log
 * @returns {URL | undefined}
 */
function extractPlayerLogGachaUrl(log) {
  let latest;
  for (const [, value] of log.matchAll(/\bweb:\s*\d+\s+url:\s*(https:\/\/[^\s"'<>]+)/g)) {
    try {
      const page = new URL(value);
      const params = page.searchParams;
      const biz = params.get('game_biz');
      const pageHosts =
        biz === 'nap_cn'
          ? ['webstatic.mihoyo.com']
          : biz === 'nap_global'
            ? ['webstatic.hoyoverse.com', 'act.hoyolab.com']
            : [];
      if (
        !pageHosts.includes(page.host) ||
        page.username ||
        page.password ||
        page.pathname !== '/nap/event/e20230424gacha-v3/index.html' ||
        params.get('auth_appid') !== 'webview_gacha' ||
        !params.get('authkey')
      ) {
        continue;
      }
      latest = new URL('https://' + API_HOSTS[biz][0] + '/common/gacha_record/api/getGachaLogV3' + page.search);
    } catch {
      // 忽略日志里不完整的行。
    }
  }
  return latest;
}

/**
 * 读 Player.log 末尾 1MB，取最近一次调频页面链接。
 * @param {string} localLow
 * @returns {Promise<URL | undefined>}
 */
async function readPlayerLogGachaUrl(localLow) {
  const log = await readLogTail(path.join(localLow, LOG_FILE));
  return log ? extractPlayerLogGachaUrl(log) : undefined;
}

/**
 * 找最新的 webCaches 版本目录下的 Cache_Data。
 * @param {string} gameDirectory 游戏安装目录
 * @returns {Promise<string>}
 */
async function findCacheDirectory(gameDirectory) {
  return findCacheData(path.join(gameDirectory, DATA_DIR));
}

/**
 * 扫描缓存目录里的所有缓存文件，按时间戳/接口代次/修改时间排序返回全部链接。
 * @param {string} directory Cache_Data
 * @returns {Promise<URL[]>}
 */
async function findGachaUrls(directory) {
  return findCacheUrls(directory, CACHE_OPTIONS);
}

/** 最新一条调频链接 */
async function findGachaUrl(directory) {
  return (await findGachaUrls(directory))[0];
}

module.exports = {
  findGameDirectory,
  findCacheDirectory,
  findGachaUrl,
  findGachaUrls,
  extractGachaUrls,
  extractPlayerLogGachaUrl,
  readPlayerLogGachaUrl,
};
