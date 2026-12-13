const { ipcMain, clipboard } = require('electron');
const {fetchGenshinGachaData} = require("./gachaAnalysisGenshin");
const { registerGachaRefresh } = require('../gachaRefreshIpc');
const {db2} = require("../../../app/database");
const db = db2;

function queryAll(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
    });
}

// 同一卡池并发刷新只执行一次，进度广播给所有等待的窗口
registerGachaRefresh('fetchGenshinGachaData', 'genshin', (report) => fetchGenshinGachaData(report));

ipcMain.handle('get-last-genshin-uid', async () => {
    try {
        const row = await new Promise((resolve, reject) => {
            db.get(
                'SELECT uid FROM genshin_gacha ORDER BY id DESC LIMIT 1',
                (err, row) => {
                    if (err) return reject(err);
                    resolve(row);
                }
            );
        });
        return row ? row.uid : null;
    } catch (err) {
        console.error('数据库中无原神抽卡记录:', err);
        return null;
    }
});


ipcMain.handle('get-genshin-player-uids', async () => {
    try {
        const rows = await new Promise((resolve, reject) => {
            db.all(
                'SELECT DISTINCT uid FROM genshin_gacha',
                (err, rows) => {
                    if (err) return reject(err);
                    resolve(rows);
                }
            );
        });
        return rows.map(row => row.uid);
    } catch (err) {
        console.error('未能从数据库获取用户UID:', err);
        return [];
    }
});


ipcMain.handle('get-genshin-gacha-records', async (event, uid) => {
    try {
        // 只取当前 UID 的记录：表可达数万行，之前全表回传、渲染层再过滤
        const rows = await queryAll(
            uid
                ? 'SELECT * FROM genshin_gacha WHERE uid = ? ORDER BY id DESC'
                : 'SELECT * FROM genshin_gacha ORDER BY id DESC',
            uid ? [uid] : [],
        );
        // 定义gacha_type对应的中文映射
        const gachaTypeMap = {
            "100": "新手祈愿",
            "200": "常驻祈愿",
            "301": "角色活动祈愿",
            "302": "武器活动祈愿",
            "400": "角色活动祈愿",
            "500": "集录祈愿",
        };
        // 替换字段
        return rows.map(record => ({
            id: record.id,
            uid: record.uid,
            gacha_id: record.gacha_id,
            card_pool_type: gachaTypeMap[record.gacha_type] || record.gacha_type,  // 替换gacha_type为card_pool_type
            item_id: record.item_id,
            count: record.count,
            timestamp: record.time,  // 替换time为timestamp
            name: record.name,
            lang: record.lang,
            item_type: record.item_type,
            quality_level: record.rank_type,  // 替换rank_type为quality_level
        }));
    } catch (err) {
        console.error('从数据库获取原神抽卡记录失败:', err);
        return [];
    }
});
