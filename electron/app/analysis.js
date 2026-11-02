const db = require('./database').db;
const dayjs = require('dayjs');
const timezone = require('dayjs/plugin/timezone');
const utc = require('dayjs/plugin/utc');

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.tz.setDefault("Asia/Shanghai");

// 分析缓存的 TTL（秒）。会话时长在游玩过程中一直在变，缓存永不过期的话
// 「今日总时长」「每日趋势的最后一天」会定格在当天第一次读取的时刻，
// 用户只能靠「刷新数据」按钮手动救回来
const CACHE_TTL_SECONDS = 60;

// 生成分析数据并写入当日缓存
function generateAndCache(type, range, callback = () => {}) {
    generateAnalysisData(type, range, (genErr, data) => {
        if (genErr) {
            callback(genErr, null);
            return;
        }
        const today = dayjs().tz("Asia/Shanghai").format("YYYY-MM-DD");
        const dataStr = JSON.stringify(data);
        const updatedAt = dayjs().tz("Asia/Shanghai").format("YYYY-MM-DD HH:mm:ss");

        db.run(`
            INSERT OR REPLACE INTO analysis_cache (analysis_type, date, data, updated_at)
            VALUES (?, ?, ?, ?)`,
            [type, today, dataStr, updatedAt],
            (insertErr) => {
                if (insertErr) {
                    callback(insertErr, null);
                } else {
                    callback(null, data, updatedAt);
                }
            });
    });
}

// 检查缓存并返回分析数据
// getAnalysisData
function getAnalysisData(type, range, callback = () => {}) {
    const today = dayjs().tz("Asia/Shanghai").format("YYYY-MM-DD");

    db.get(`
        SELECT data, updated_at FROM analysis_cache 
        WHERE analysis_type = ? AND date = ?`, 
        [type, today], 
        (err, row) => {
            if (err) {
                callback(err, null);
                return;
            }
            // 当天还没算过（首次启动/换天）时必须补算。
            // 这里以前没有 else 分支：回调永远不触发，渲染进程 await 的
            // fetch-analysis-data 就永久挂起，主页所有卡片停在空态直到手动点「刷新数据」
            if (!row || !row.data) {
                generateAndCache(type, range, callback);
                return;
            }
            let parsed;
            try {
                parsed = JSON.parse(row.data);
            } catch {
                // 缓存损坏（例如同步覆盖了半个库文件）：删掉重建，而不是让异常带走主进程
                console.error(`分析缓存损坏，已重建: ${type}`);
                db.run(`DELETE FROM analysis_cache WHERE analysis_type = ? AND date = ?`, [type, today]);
                generateAndCache(type, range, callback);
                return;
            }
            // updated_at 里存的是本地墙钟字符串，按上海时区解析才对得上
            const ageSeconds = dayjs().tz("Asia/Shanghai")
                .diff(dayjs.tz(row.updated_at, "Asia/Shanghai"), 'second');
            if (!Number.isFinite(ageSeconds) || ageSeconds >= CACHE_TTL_SECONDS) {
                generateAndCache(type, range, callback);
                return;
            }
            callback(null, parsed, row.updated_at);
        }
    );
}

// 生成分析数据
function generateAnalysisData(type, range, callback = () => {}) {
    const today = dayjs().tz("Asia/Shanghai").format("YYYY-MM-DD");
    const startDate = dayjs().subtract(6, 'months').startOf('month').format('YYYY-MM-DD');

    if (type === 'today_total_time') {
        // 走 session_days：跨零点的会话按天切片，玩到凌晨的那段算今天的
        db.all(`
            SELECT SUM(seconds) AS total_time FROM session_days 
            WHERE day = ?`, 
            [today], 
            (err, rows) => {
                if (err) {
                    console.error("Error generating today total time:", err);
                    callback(err, null);
                } else {
                    callback(null, { total_time_today: rows[0]?.total_time || 0 });
                }
            }
        );

    } else if (type === 'yesterday_total_time') {
        const yesterday = dayjs().subtract(1, 'day').tz("Asia/Shanghai").format("YYYY-MM-DD");
        db.all(`
            SELECT SUM(seconds) AS total_time FROM session_days 
            WHERE day = ?`, 
            [yesterday], 
            (err, rows) => {
                if (err) {
                    console.error("Error generating yesterday total time:", err);
                    callback(err, null);
                } else {
                    callback(null, { total_time_yesterday: rows[0]?.total_time || 0 });
                }
            }
        );

    } else if (type === 'weekly_game_time') {
        db.all(`
            SELECT games.name AS game_name, session_days.day AS date, SUM(session_days.seconds) AS total_time 
            FROM session_days 
            JOIN games ON games.id = session_days.game_id 
            WHERE session_days.day >= ? 
            GROUP BY session_days.game_id, session_days.day 
            ORDER BY date DESC`, 
            [startDate], 
            (err, rows) => {
                if (err) {
                    console.error("Error generating weekly game time data:", err);
                    callback(err, null);
                } else {
                    const data = rows.map(row => ({
                        game_name: row.game_name,
                        date: row.date,
                        total_time: row.total_time
                    }));
                    callback(null, data);
                }
            }
        );

    } else if (type === 'monthly_trend') {
        db.all(`
            SELECT day AS date, SUM(seconds) AS total_time 
            FROM session_days 
            WHERE day >= ? 
            GROUP BY day 
            ORDER BY day DESC`, 
            [startDate], 
            (err, rows) => {
                if (err) {
                    console.error("Error generating monthly trend data:", err);
                    callback(err, null);
                } else {
                    const data = rows.map(row => ({
                        date: row.date,
                        total_time: row.total_time
                    }));
                    callback(null, data);
                }
            }
        );

    } else if (type === 'half_year_distribution') {
        db.all(`
            SELECT games.name AS game_name, session_days.day AS date, SUM(session_days.seconds) AS total_time 
            FROM session_days 
            JOIN games ON games.id = session_days.game_id 
            WHERE session_days.day >= ? 
            GROUP BY games.id, session_days.day 
            ORDER BY game_name, date`, 
            [startDate], 
            (err, rows) => {
                if (err) {
                    console.error("Error generating half-year distribution data:", err);
                    callback(err, null);
                } else {
                    const data = rows.map(row => ({
                        game_name: row.game_name,
                        date: row.date,
                        total_time: row.total_time
                    }));
                    callback(null, data);
                }
            }
        );

    } else if (type === 'total_time_distribution') {
        db.all(`
            SELECT name AS game_name, total_time 
            FROM games
        `,
        (err, rows) => {
            if (err) {
                console.error("Error generating total time distribution data:", err);
                callback(err, null);
            } else {
                const data = rows.map(row => ({
                    game_name: row.game_name,
                    total_time: row.total_time
                }));
                callback(null, data);
                }
            }
        );

    } else {
        callback(new Error(`Unknown analysis type: ${type}`), null);
    }
}




// 刷新指定分析数据
function refreshAnalysisData(type, callback = () => {}) {
    generateAndCache(type, null, callback);
}





module.exports = {
    generateAnalysisData,
    getAnalysisData,
    refreshAnalysisData
};
