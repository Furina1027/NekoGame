const { ipcMain, clipboard, shell } = require('electron');
const os = require('node:os');
const path = require('node:path');
const { db } = require('../../../app/database');
const { getGachaUrlByCookie } = require('../../mihoyo/gachaLink');
const { findGameDirectory, findCacheDirectory, findGachaUrls, readPlayerLogGachaUrl } = require('./zzzCache');
const { selectGachaUrl } = require('./gachaRequests');

const localLow = path.join(os.homedir(), 'AppData', 'LocalLow');

/** 游戏库里登记的绝区零可执行文件路径 */
function registeredGamePaths() {
  return new Promise((resolve) => {
    db.all("SELECT path FROM games WHERE lower(path) LIKE '%zenlesszonezero.exe'", (error, rows) => {
      if (error) return resolve([]);
      resolve(rows.map((row) => row.path));
    });
  });
}

async function getCacheDirectory() {
  const gameDirectory = await findGameDirectory(await registeredGamePaths(), localLow);
  return findCacheDirectory(gameDirectory);
}

/**
 * 收集本地可用的调频链接：Player.log 里最近一次打开的页面 + 全部缓存文件。
 * 两个来源互不依赖，任何一个失败都不影响另一个。
 * @returns {Promise<string[]>}
 */
async function collectCachedUrls() {
  const [log, cache] = await Promise.allSettled([
    readPlayerLogGachaUrl(localLow),
    getCacheDirectory().then(findGachaUrls),
  ]);
  const urls = [];
  if (log.status === 'fulfilled' && log.value) urls.push(log.value.href);
  if (cache.status === 'fulfilled') urls.push(...cache.value.map((url) => url.href));
  if (urls.length) return urls;
  throw (cache.status === 'rejected' && cache.reason) || new Error('没有可用的调频记录链接。');
}

// IPC 接口
ipcMain.handle('getZZZLink', async () => {
  return await getZZZUrl();
});

/**
 * 取绝区零调频链接。
 * 先走米游社 cookie 换 authkey，失败再从游戏缓存里抠；
 * 返回的 candidates 供翻页过程中链接过期时轮换。
 * @returns {Promise<{success:boolean, message:string, url?:string, source?:'cookie'|'cache', candidates?:string[]}>}
 */
async function getZZZUrl() {
  // 1) 米游社 cookie 路线
  try {
    const cookie = await getGachaUrlByCookie('zzz', {});
    if (cookie.success) {
      // Electron 44+ 的 clipboard 写入改为异步，等写完再返回
      await clipboard.writeText(cookie.url);
      const cached = await collectCachedUrls().catch(() => []);
      return {
        success: true,
        source: 'cookie',
        url: cookie.url,
        candidates: [cookie.url, ...cached],
        message: `绝区零抽卡链接已通过米游社获取，已复制到剪贴板。\n${cookie.url}`,
      };
    }
  } catch (error) {
    console.warn(`[mihoyo] zzz cookie 路线异常: ${error.message}`);
  }

  // 2) 游戏缓存兜底
  try {
    const candidates = await collectCachedUrls();
    const url = await selectGachaUrl(candidates);
    await clipboard.writeText(url);
    return {
      success: true,
      source: 'cache',
      url,
      candidates,
      message: `抽卡链接已从游戏缓存获取并复制到剪贴板！\n${url}`,
    };
  } catch (error) {
    console.error(`绝区零获取调频记录失败: ${error.message}`);
    return { success: false, message: `绝区零获取调频记录失败\n错误信息: ${error.message}` };
  }
}

/** 打开调频缓存目录，方便用户手动排查 */
ipcMain.handle('clear-zzz-url-cache', async () => {
  try {
    const directory = await getCacheDirectory();
    const error = await shell.openPath(directory);
    if (error) throw new Error(error);
    return { success: true, message: `已打开调频缓存目录\n${directory}`, path: directory };
  } catch (error) {
    console.error('[clear-zzz-url-cache] error:', error.message);
    return { success: false, message: `操作失败: ${error.message}` };
  }
});

module.exports = { getZZZUrl, collectCachedUrls };
