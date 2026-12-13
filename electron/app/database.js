const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const dayjs = require('dayjs');
const timezone = require('dayjs/plugin/timezone');
const utc = require('dayjs/plugin/utc');

dayjs.extend(utc);
dayjs.extend(timezone);
const chinaTimezone = 'Asia/Shanghai';

// 全库统一的时间格式（本地墙钟）。之前 start_time 写本地格式、
// endSession 写 ISO 格式，字符串比较永远错位，派生出多条死逻辑。
const TIME_FORMAT = 'YYYY-MM-DD HH:mm:ss';
const nowLocal = () => dayjs().tz(chinaTimezone).format(TIME_FORMAT);


// 获取 nekoGameFolderPath
const nekoGameFolderPath = process.env.NEKO_GAME_FOLDER_PATH;

const db = new sqlite3.Database(path.join(nekoGameFolderPath, "neko_game.db"), (err) => {
    if (err) {
        console.error("Database connection failed:", err.message);
    } else {
        console.log("Connected to the database.");
    }
});
const db2 = new sqlite3.Database(path.join(nekoGameFolderPath, "gacha_data.db"), (err) => {
    if (err) {
        console.error("Database connection failed:", err.message);
    } else {
        console.log("Connected to the database.");
    }
});


// 初始化数据库函数
function initializeDatabase() {
    db.serialize(() => {
        // 创建 games 表
        db.run(`
            CREATE TABLE IF NOT EXISTS games (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                icon BLOB,
                poster_vertical BLOB,
                poster_horizontal BLOB,
                path TEXT UNIQUE NOT NULL,
                total_time INTEGER DEFAULT 0
            )
        `, (err) => {
            if (err) {
                console.error("Error creating games table:", err.message);
            } else {
                console.log("Games table created or already exists.");
            }
        });

        // 创建 game_sessions 表
        db.run(`
            CREATE TABLE IF NOT EXISTS game_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                game_id INTEGER NOT NULL,
                start_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                end_time TIMESTAMP,
                duration INTEGER,
                FOREIGN KEY (game_id) REFERENCES games (id)
            )
        `, (err) => {
            if (err) {
                console.error("Error creating game_sessions table:", err.message);
            } else {
                console.log("Game_sessions table created or already exists.");
            }
        });

        // 新增设置表
        db.run(`
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT
            )
        `, (err) => {
            if (err) {
                console.error("Error creating settings table:", err.message);
            } else {
                console.log("Settings table created or already exists.");
            }
        });

        // 创建分析数据缓存表
        db.run(`
            CREATE TABLE IF NOT EXISTS analysis_cache (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                analysis_type TEXT NOT NULL,
                date DATE NOT NULL,
                data TEXT NOT NULL,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(analysis_type, date)
            )
        `, (err) => {
            if (err) console.error("Error creating analysis_cache table:", err.message);
            else console.log("Analysis cache table created or already exists.");
        });

        // 创建索引以优化查询性能
        db.run(`
            CREATE INDEX IF NOT EXISTS idx_game_sessions_game_id ON game_sessions (game_id)
        `, (err) => {
            if (err) {
                console.error("Error creating index on game_sessions (game_id):", err.message);
            } else {
                console.log("Index on game_sessions (game_id) created or already exists.");
            }
        });

        db.run(`
            CREATE INDEX IF NOT EXISTS idx_game_sessions_start_time ON game_sessions (start_time)
        `, (err) => {
            if (err) {
                console.error("Error creating index on game_sessions (start_time):", err.message);
            } else {
                console.log("Index on game_sessions (start_time) created or already exists.");
            }
        });

        // 跨天会话按自然日切片的视图。
        // 一条 23:00 → 次日 02:00 的会话原先整段算进「开始日」，于是出现
        // 「昨天 3 小时、今天 0 分钟，可总计一直在涨」。所有「按天」的聚合
        // （每日趋势、出勤表、今日/昨日总时长、各游戏按天分布）都改读这个视图。
        // 进行中的会话（end_time 为 NULL）用 start_time + duration 推出实时终点，
        // 这样正在玩的这段也能立刻计入「今日」。
        // 视图定义必须每次启动重建：IF NOT EXISTS 会让旧版本创建的定义一直生效，
        // 一旦以后改了切片逻辑，装了新版本的用户库里仍是旧视图——数字看着正常但是错的。
        // 启动期这里是串行执行的（tracker 还没开始跑），DROP+CREATE 之间没有并发查询。
        db.run(`DROP VIEW IF EXISTS session_days`, (err) => {
            if (err) console.error("Error dropping session_days view:", err.message);
        });
        db.run(`
            CREATE VIEW IF NOT EXISTS session_days AS
            WITH RECURSIVE
            src AS (
                SELECT id, game_id, start_time,
                       COALESCE(end_time, datetime(start_time, '+' || COALESCE(duration, 0) || ' seconds')) AS real_end
                FROM game_sessions
                WHERE start_time IS NOT NULL
            ),
            seg(id, game_id, day, seg_start, seg_end) AS (
                SELECT id, game_id, DATE(start_time), start_time,
                       MIN(real_end, datetime(DATE(start_time), '+1 day'))
                FROM src
                UNION ALL
                -- 只要这一段还没到会话真正的终点就继续切下一段
                SELECT seg.id, seg.game_id, DATE(seg.seg_end), seg.seg_end,
                       MIN(src.real_end, datetime(DATE(seg.seg_end), '+1 day'))
                FROM seg JOIN src ON src.id = seg.id
                WHERE seg.seg_end < src.real_end
            )
            SELECT id, game_id, day,
                   CAST(MAX(0, strftime('%s', seg_end) - strftime('%s', seg_start)) AS INTEGER) AS seconds
            FROM seg
        `, (err) => {
            if (err) {
                console.error("Error creating session_days view:", err.message);
            } else {
                console.log("session_days view created or already exists.");
            }
        });
    });
    db2.serialize(() => {
        db2.run(`
            CREATE TABLE IF NOT EXISTS starRail_gacha (
                id TEXT PRIMARY KEY,
                uid TEXT NOT NULL,
                gacha_id TEXT NOT NULL,
                gacha_type TEXT NOT NULL,
                item_id TEXT,
                count INTEGER,
                time TEXT NOT NULL,
                name TEXT,
                lang TEXT,
                item_type TEXT,
                rank_type INTEGER
            );
        `, (err) => {
            if (err) {
                console.error("Failed to initialize starRail_gacha table:", err.message);
            } else {
                console.log("starRail_gacha table initialized successfully.");
            }
        });
        db2.run(`
            CREATE TABLE IF NOT EXISTS genshin_gacha (
                id TEXT PRIMARY KEY,
                uid TEXT NOT NULL,
                gacha_id TEXT,
                gacha_type TEXT NOT NULL,
                item_id TEXT DEFAULT '',
                count INTEGER,
                time TEXT NOT NULL,
                name TEXT,
                lang TEXT,
                item_type TEXT,
                rank_type INTEGER
            );
        `, (err) => {
            if (err) {
                console.error("Failed to initialize genshin_gacha table:", err.message);
            } else {
                console.log("genshin_gacha table initialized successfully.");
            }
        });
        db2.run(`
            CREATE TABLE IF NOT EXISTS zzz_gacha (
                id TEXT PRIMARY KEY,
                uid TEXT NOT NULL,
                gacha_id TEXT,
                gacha_type TEXT NOT NULL,
                item_id TEXT,
                count INTEGER,
                time TEXT NOT NULL,
                name TEXT,
                lang TEXT,
                item_type TEXT,
                rank_type INTEGER
            );
        `, (err) => {
            if (err) {
                console.error("Failed to initialize zzz_gacha table:", err.message);
            } else {
                console.log("zzz_gacha table initialized successfully.");
            }
        });
        db2.run(`
            CREATE TABLE IF NOT EXISTS miliastra_gacha (
                id TEXT PRIMARY KEY,
                uid TEXT NOT NULL,
                gacha_id TEXT,
                gacha_type TEXT NOT NULL,
                item_id TEXT,
                count INTEGER,
                time TEXT NOT NULL,
                name TEXT,
                lang TEXT,
                item_type TEXT,
                rank_type INTEGER
            );
        `, (err) => {
            if (err) {
                console.error("Failed to initialize miliastra_gacha table:", err.message);
            } else {
                console.log("miliastra_gacha table initialized successfully.");
            }
        });

        // 抽卡表按 (uid, gacha_type) 过滤、DISTINCT uid、GROUP BY uid 都很频繁，
        // 没有索引时全部走全表扫描（记录可达数万行）
        for (const table of ['genshin_gacha', 'starRail_gacha', 'zzz_gacha', 'miliastra_gacha']) {
            db2.run(`CREATE INDEX IF NOT EXISTS idx_${table}_uid_type ON ${table} (uid, gacha_type)`, (err) => {
                if (err) console.error("Error creating gacha index:", err.message);
            });
        }
    });
    // 上次运行异常退出遗留的进行中会话，启动时统一收口
    closeOrphanSessions();
}


// 添加游戏信息
function addGame(gameData, callback) {
    const { name, icon, poster_vertical, poster_horizontal, path } = gameData;
    db.run(
        `INSERT INTO games (name, icon, poster_vertical, poster_horizontal, path) VALUES (?, ?, ?, ?, ?)`,
        [name, icon, poster_vertical, poster_horizontal, path],
        function (err) {
            if (err) return callback(err);
            callback(null, this.lastID);
        }
    );
}


function getSetting(key, callback) {
    db.get(`SELECT value FROM settings WHERE key = ?`, [key], (err, row) => {
        if (err) {
            console.error("Error fetching setting:", err);
            callback(err);
        } else {
            callback(null, row ? row.value : "false"); // 返回默认值 "false"
        }
    });
}


function setSetting(key, value, callback) {
    db.run(`INSERT INTO settings (key, value) VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [key, value], (err) => {
        if (err) {
            console.error("Error setting value:", err);
            callback(err);
        } else {
            callback(null);
        }
    });
}





// 获取游戏详细信息
function getGameDetails(gameId, callback) {
    db.get(`
        SELECT g.name, g.icon, g.poster_horizontal, g.poster_vertical, g.path,
               g.total_time, 
               (SELECT end_time FROM game_sessions WHERE game_id = g.id ORDER BY end_time DESC LIMIT 1) AS last_played,
               (SELECT CASE WHEN g.total_time > 0 THEN 
                   (SELECT COUNT(*) + 1 FROM games AS g2 WHERE g2.total_time > g.total_time)
                   ELSE '--' END) AS rank,
               (SELECT AVG(daily.seconds) / 3600  -- 将秒数转换为小时
                FROM (
                    -- 按天切片后的日均：跨天会话不再整段压在开始日
                    SELECT SUM(seconds) AS seconds
                    FROM session_days
                    WHERE game_id = g.id
                    AND day >= strftime('%Y-%m-%d', 'now', '+8 hours', '-6 months')
                    GROUP BY day
                ) AS daily
               ) AS avg_daily_time  -- 平均每日游戏时长
        FROM games AS g
        WHERE g.id = ?
    `, [gameId], callback);
}

// 获取游戏时长趋势数据
function getGameTrendData(gameId, callback) {
    db.all(`
        SELECT day AS date, SUM(seconds) AS total_time
        FROM session_days
        WHERE game_id = ?
        GROUP BY day
        ORDER BY day DESC
        LIMIT 30
    `, [gameId], (err, rows) => {
        if (err) return callback(err);
        const sortedRows = rows.sort((a, b) => new Date(a.date) - new Date(b.date));
        callback(null, sortedRows);
    });
}



/**
 * 按会话明细重算某款游戏（或全部游戏）的总时长。
 * total_time 是派生数据，任何会话变更后都应重算，避免和 game_sessions 漂移。
 */
function recomputeTotal(gameId, callback = () => {}) {
    const where = gameId == null ? '' : ' WHERE id = ?';
    const params = gameId == null ? [] : [gameId];
    db.run(`
        UPDATE games SET total_time = COALESCE((
            SELECT SUM(duration) FROM game_sessions
            WHERE game_id = games.id AND duration > 0 AND end_time >= start_time
        ), 0)${where}
    `, params, (err) => callback(err));
}


function startSession(gameId, callback) {
    const startTime = nowLocal();
    // 进行中的会话 end_time 留空，由 gameTracker 每 15 秒推进；
    // 之前把 end_time 预填成 start_time，导致 endSession 的
    // `WHERE end_time IS NULL` 永远匹配不到，成了死逻辑
    db.run(`
        INSERT INTO game_sessions (game_id, start_time, end_time, duration)
        VALUES (?, ?, NULL, NULL)
    `, [gameId, startTime], function (err) {
        if (err) {
            console.error("Error starting session:", err);
            callback(err);
        } else {
            callback(null, this.lastID); // 返回新 session 的 ID
        }
    });
}



/**
 * 进行一次中会话的时长推进（gameTracker 每 15 秒调用一次）。
 *
 * 关键：这里只写 duration，绝不写 end_time。end_time IS NULL 是「会话仍在进行」
 * 的唯一标记，tick 一旦自己写上 end_time，后续 tick 的 `WHERE end_time IS NULL`
 * 就永久不再成立，会话时长会被冻结在第一次 tick 的水平（2.3.19 线上表现：
 * 每条会话都只有 14~16 秒，界面上「每天都有出勤、但每天 0.0 小时」）。
 */
function tickSession(sessionId, gameId, callback = () => {}) {
    const now = nowLocal();
    db.run(`
        UPDATE game_sessions
        SET duration = strftime('%s', ?) - strftime('%s', start_time)
        WHERE id = ? AND end_time IS NULL
    `, [now, sessionId], function (err) {
        if (err) return callback(err, 0);
        const changes = this.changes;
        if (!changes) return callback(null, 0);
        // 进行中的会话也计入总时长：duration 已实时推进，重算即可保持一致
        recomputeTotal(gameId, (totalErr) => callback(totalErr, changes));
    });
}


function endSession(gameId, callback) {
    // 收尾该游戏所有仍在进行中的会话：落最终 end_time 与 duration。
    // 正常情况下这就是游戏退出后紧跟的那一次 tick，误差不超过一个 15 秒周期。
    const endTime = nowLocal();
    db.run(`
        UPDATE game_sessions 
        SET end_time = ?, duration = strftime('%s', ?) - strftime('%s', start_time)
        WHERE game_id = ? AND end_time IS NULL
    `, [endTime, endTime, gameId], function (err) {
        if (err) return callback(err);
        const changes = this.changes;
        recomputeTotal(gameId, (totalErr) => callback(totalErr, changes));
    });
}


// 应用启动时收尾上次异常退出遗留的进行中会话。
// 这里保留 tick 已经累计的 duration，只补一个与之一致的 end_time——
// 之前无差别置 0（start_time = end_time）会把「上班时游戏跑着、应用被强杀」
// 那一整段已经记录下来的时长抹掉。duration 为 NULL 的是 2.3.18 写空 start_time
// 时期的残渣，仍按 0 秒处理，交给「检查与整理数据」的 `start_time = end_time` 清掉。
function closeOrphanSessions() {
    db.run(`
        UPDATE game_sessions
        SET end_time = datetime(start_time, '+' || COALESCE(duration, 0) || ' seconds'),
            duration = COALESCE(duration, 0)
        WHERE end_time IS NULL
    `, (err) => {
        if (err) console.error("Error closing orphan sessions:", err.message);
        else recomputeTotal(null, (totalErr) => {
            if (totalErr) console.error("Error recomputing total time:", totalErr.message);
        });
    });
}


// 查询游戏时长数据
function getGameTimeData(callback) {
    // 走 session_days（按天切片）而不是直接聚合 game_sessions：
    // 「今日」= 这一天真正玩了多久，跨零点的会话按天拆开，不再整段压在开始日
    const today = dayjs().tz(chinaTimezone).format('YYYY-MM-DD');
    const twoWeeksAgo = dayjs().tz(chinaTimezone).subtract(14, 'days').format('YYYY-MM-DD');

    db.all(`
        SELECT 
            g.id,
            g.name,
            g.icon,
            g.poster_horizontal,
            g.poster_vertical,
            g.total_time,
            g.path,
            COALESCE(SUM(CASE WHEN d.day = ? THEN d.seconds ELSE 0 END), 0) AS today_time,
            COALESCE(SUM(CASE WHEN d.day >= ? THEN d.seconds ELSE 0 END), 0) AS two_weeks_time
        FROM games g
        LEFT JOIN session_days d ON g.id = d.game_id
        GROUP BY g.id
        ORDER BY today_time DESC
    `, [today, twoWeeksAgo], (err, rows) => {
        if (err) {
            console.error("Error fetching game time data:", err);
            callback(err);
        } else {
            callback(null, rows);
        }
    });
}

function deleteGame(gameId, callback) {
    // games 与 game_sessions 分两条删，包进事务：任一条失败时不留孤儿 session
    db.serialize(() => {
        let firstError = null;
        db.run('BEGIN');
        db.run(`DELETE FROM games WHERE id = ?`, [gameId], (err) => {
            firstError = firstError ?? err;
        });
        db.run(`DELETE FROM game_sessions WHERE game_id = ?`, [gameId], (err) => {
            firstError = firstError ?? err;
            if (firstError) {
                db.run('ROLLBACK', () => callback(firstError));
            } else {
                db.run('COMMIT', (commitErr) => callback(commitErr ?? null));
            }
        });
    });
}

// 检查路径是否已存在
function updateGame(gameData, callback) {
    const { id, name, icon, poster_vertical, poster_horizontal, path } = gameData;

    db.get(`SELECT id FROM games WHERE path = ? AND id != ?`, [path, id], (err, row) => {
        if (row) {
            return callback(new Error("游戏路径已存在"));
        }
        db.run(`
            UPDATE games SET name = ?, icon = ?, poster_vertical = ?, poster_horizontal = ?, path = ?
            WHERE id = ?
        `, [name, icon, poster_vertical, poster_horizontal, path, id], callback);
    });
}

//获取过去半年的每日游戏时长数据（按自然日切片，跨天会话不再整段压在开始日）
function getGameDailyTimeData(gameId, callback) {
    const sixMonthsAgo = dayjs().tz(chinaTimezone).subtract(6, 'months').format('YYYY-MM-DD');
    db.all(`
        SELECT day AS date, SUM(seconds) AS total_time
        FROM session_days
        WHERE game_id = ? AND day >= ?
        GROUP BY day
        ORDER BY day ASC
    `, [gameId, sixMonthsAgo], (err, rows) => {
        if (err) {
            console.error("Error fetching daily time data:", err);
            callback(err);
        } else {
            // day 已经是 Asia/Shanghai 的本地日期字符串，无需再转时区
            callback(null, rows.map(row => ({ date: row.date, total_time: row.total_time })));
        }
    });
}





/**
 * 关闭两个数据库连接。替换/复制数据库文件前必须先关闭：
 * SQLite 连接持有页缓存与文件句柄，直接字节覆写正在使用的库文件极易损坏。
 * 注意关闭后模块级 db/db2 引用失效，调用方随后应重启应用（app.relaunch）。
 */
function closeDatabases() {
    const close = (database) => new Promise((resolve) => database.close((err) => {
        if (err) console.error('关闭数据库失败:', err.message);
        resolve();
    }));
    return Promise.all([close(db2), close(db)]);
}


// 导出数据库实例和初始化函数
module.exports = {
    db,
    db2,
    initializeDatabase,
    closeDatabases,
    closeOrphanSessions,
    addGame,
    startSession,
    tickSession,
    endSession,
    recomputeTotal,
    getGameTimeData,
    getGameDetails,
    getGameTrendData,
    deleteGame,
    updateGame,
    getSetting,
    setSetting,
    getGameDailyTimeData,
};
