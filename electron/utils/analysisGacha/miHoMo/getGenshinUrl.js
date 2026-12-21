const { ipcMain, clipboard, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { getGachaUrlByCookie } = require('../../mihoyo/gachaLink');
const { findCacheDirectory, findGachaUrls } = require('./cacheLinks');
const { selectGachaUrl } = require('./gachaRequests');

/** 原神 / 千星奇域共用 hk4e 客户端的抽卡缓存 */
const CACHE_OPTIONS = {
    biz: /^hk4e_/,
    apiPath: /^\/common\/gacha_record\/api\/get(GachaLog|LdGachaLog)(V3)?$/,
};

// 动态获取日志路径（旧版是 output_log.txt，新版 Unity 改用 Player.log）
function getLogPath() {
    const basePath = path.join(process.env.USERPROFILE, 'AppData', 'LocalLow', 'miHoYo');
    const candidates = [
        path.join(basePath, 'Genshin Impact', 'output_log.txt'),
        path.join(basePath, '原神', 'output_log.txt'),
        path.join(basePath, 'Genshin Impact', 'Player.log'),
        path.join(basePath, '原神', 'Player.log'),
    ];
    return candidates.find((file) => fs.existsSync(file)) || null;
}

/** 从日志中解析游戏目录（返回 *_Data 目录） */
function extractGameDir(logContent) {
    const match = logContent.match(/([A-Z]:\\.+?\\(GenshinImpact_Data|YuanShen_Data))/);
    return match ? match[1] : null;
}

/** 解析出当前生效的缓存目录 */
async function getCacheDirectory() {
    const logPath = getLogPath();
    if (!logPath) throw new Error('未找到原神日志文件，请确认游戏是否启动过。');
    const gameDir = extractGameDir(fs.readFileSync(logPath, 'utf-8'));
    if (!gameDir) throw new Error('无法解析游戏路径，请确保日志文件完整。');
    return findCacheDirectory(gameDir);
}

/**
 * 收集本地可用的抽卡链接（扫描全部缓存文件，而不是只看 data_2）。
 * @returns {Promise<string[]>}
 */
async function collectCachedUrls() {
    const cacheDir = await getCacheDirectory();
    const urls = await findGachaUrls(cacheDir, CACHE_OPTIONS);
    return urls.map((url) => url.href);
}

// IPC 接口
ipcMain.handle('getGenshinWishLink', async () => {
    return await getGenshinWishUrl();
});

/**
 * 取原神 / 千星奇域抽卡链接。
 * 先走米游社 cookie 换 authkey，失败再扫游戏缓存；
 * 返回的 candidates 供翻页过程中链接过期时轮换。
 * @param {{gameKey?: 'genshin'|'miliastra'}} opts
 * @returns {Promise<{success:boolean, message:string, url?:string, source?:'cookie'|'cache', candidates?:string[]}>}
 */
async function getGenshinWishUrl(opts = {}) {
    const gameKey = opts.gameKey || 'genshin';

    // 1) 米游社 cookie 路线
    try {
        const cookie = await getGachaUrlByCookie(gameKey, {});
        if (cookie.success) {
            // Electron 44+ 的 clipboard 写入改为异步，等写完再返回
            await clipboard.writeText(cookie.url);
            const cached = await collectCachedUrls().catch(() => []);
            return {
                success: true,
                source: 'cookie',
                url: cookie.url,
                candidates: [cookie.url, ...cached],
                message: `抽卡链接已通过米游社获取，已复制到剪贴板。\n${cookie.url}`,
            };
        }
    } catch (error) {
        console.warn(`[mihoyo] ${gameKey} cookie 路线异常: ${error.message}`);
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
            message: `祈愿记录链接已从游戏缓存获取并复制到剪贴板！\n${url}`,
        };
    } catch (error) {
        console.error('获取祈愿纪录失败:', error.message);
        return { success: false, message: `获取祈愿纪录失败\n错误信息: ${error.message}` };
    }
}

/** 打开抽卡缓存目录 */
ipcMain.handle('clear-genshin-url-cache', async () => {
    try {
        const cacheDir = await getCacheDirectory();
        const error = await shell.openPath(cacheDir);
        if (error) throw new Error(error);
        return { success: true, message: `已打开缓存目录\n${cacheDir}`, path: cacheDir };
    } catch (error) {
        console.error('[clear-genshin-url-cache] error:', error.message);
        return { success: false, message: `操作失败: ${error.message}` };
    }
});

module.exports = { getGenshinWishUrl };
