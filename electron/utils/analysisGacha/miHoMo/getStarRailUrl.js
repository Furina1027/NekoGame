const { ipcMain, clipboard, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { getGachaUrlByCookie } = require('../../mihoyo/gachaLink');
const { findCacheDirectory, findGachaUrls } = require('./cacheLinks');
const { selectGachaUrl } = require('./gachaRequests');

const GameLogPath = {
    CN: path.join('miHoYo', '崩坏：星穹铁道'),
    GLOBAL: path.join('Cognosphere', 'Star Rail')
};

const CACHE_OPTIONS = {
    biz: /^hkrpg_/,
    apiPath: /^\/common\/hkrpg_gacha_record\/api\/get(GachaLog|LdGachaLog)(V3)?$/,
};

function getGameLogPath() {
    const basePath = path.join(os.homedir(), 'AppData', 'LocalLow');
    const candidatePaths = [
        path.join(basePath, GameLogPath.CN),
        path.join(basePath, GameLogPath.GLOBAL),
    ];

    for (const candidate of candidatePaths) {
        const logFile = path.join(candidate, 'Player.log');
        if (fs.existsSync(logFile)) {
            return logFile;
        }
    }
    return null;
}

/** 从 Player.log / Player-prev.log 解析游戏数据目录 */
function getGameInstallPath() {
    const logPath = getGameLogPath();
    if (!logPath) return null;

    const logFiles = [logPath, logPath.replace('Player.log', 'Player-prev.log')];
    for (const file of logFiles) {
        if (fs.existsSync(file)) {
            const content = fs.readFileSync(file, 'utf-8');
            const match = content.match(/Loading player data from (.+?)data\.unity3d/);
            if (match) {
                return match[1].trim();
            }
        }
    }
    return null;
}

/** 解析出当前生效的缓存目录 */
async function getCacheDirectory() {
    const gamePath = getGameInstallPath();
    if (!gamePath) throw new Error('未找到崩铁日志文件，请启动过游戏后再尝试。');
    return findCacheDirectory(gamePath);
}

/**
 * 收集本地可用的抽卡链接（扫描全部缓存文件）。
 * @returns {Promise<string[]>}
 */
async function collectCachedUrls() {
    const cacheDir = await getCacheDirectory();
    const urls = await findGachaUrls(cacheDir, CACHE_OPTIONS);
    return urls.map((url) => url.href);
}

// 添加 IPC 接口
ipcMain.handle('getStarRailUrl', async () => {
    return getStarRailLink();
});

/**
 * 取崩铁抽卡链接。
 * ⚠️ 崩铁的 genAuthKey authkey 调 getGachaLog 会返回 -100，所以实际只走缓存；
 *    仍先试一次 cookie，万一米哈游哪天放行，把 constants 里 cookieSupported 改成 true 即可。
 * @returns {Promise<{success:boolean, message:string, url?:string, source?:'cookie'|'cache', candidates?:string[]}>}
 */
async function getStarRailLink() {
    // 1) 米游社 cookie 路线（大概率失败，失败不影响兜底）
    try {
        const cookie = await getGachaUrlByCookie('starrail', {});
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
        console.warn(`[mihoyo] starrail cookie 路线异常: ${error.message}`);
    }

    // 2) 游戏缓存兜底（崩铁唯一可靠的来源）
    try {
        const candidates = await collectCachedUrls();
        const url = await selectGachaUrl(candidates);
        await clipboard.writeText(url);
        return {
            success: true,
            source: 'cache',
            url,
            candidates,
            message: `星铁抽卡链接获取成功，已复制到剪贴板。\n${url}`,
        };
    } catch (error) {
        return { success: false, message: `星铁抽卡链接获取失败\n${error.message}` };
    }
}

/** 打开抽卡缓存目录 */
ipcMain.handle('clear-starRail-url-cache', async () => {
    try {
        const cacheDir = await getCacheDirectory();
        const error = await shell.openPath(cacheDir);
        if (error) throw new Error(error);
        return { success: true, message: `已打开缓存目录\n${cacheDir}`, path: cacheDir };
    } catch (error) {
        console.error('[clear-starRail-url-cache] error:', error.message);
        return { success: false, message: `操作失败: ${error.message}` };
    }
});

module.exports = { getStarRailLink };
