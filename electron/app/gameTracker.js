const { spawn } = require('child_process');
const { TextDecoder } = require('util');
const path = require('path');
const { startSession, endSession, tickSession, db } = require('./database');
const { ipcMain } = require('electron');

const trackedGames = {}; // key = 游戏完整路径；value = 该游戏的追踪状态
let trackingTimer = null;
let detecting = false; // 防止上一次 tasklist 还没返回就被下一轮重入

// 取可执行文件名。用 win32 语义：云同步来的路径可能是 '/' 分隔，
// 用 path.basename / split('\\') 会解析不出名字，那个游戏就完全不计时
function exeNameOf(gamePath) {
    return path.win32.basename(String(gamePath || '')).toLowerCase();
}

// 初始化游戏列表，把数据库里的游戏登记到 `trackedGames`
function initializeTrackedGames() {
    db.all("SELECT id, name, path, total_time FROM games", (err, rows) => {
        if (err) {
            console.error("Error fetching games from database:", err);
            return;
        }
        const validKeys = new Set();

        // 同一个 exe 名可能对应多款游戏（Game.exe / Launcher.exe 很常见），
        // 而 tasklist 只给进程名、给不出路径，无法区分是谁在跑。
        // 原实现以 exe 名为 key，后读到的游戏会把前一个顶掉：前一款永远不计时。
        // 现在以完整路径为 key，同名冲突时只让 id 最小的一款参与计时（避免重复计时），
        // 并在日志里明确告警，而不是静默丢数据。
        const byExe = new Map();
        rows.forEach(row => {
            const exe = exeNameOf(row.path);
            if (!byExe.has(exe)) byExe.set(exe, []);
            byExe.get(exe).push(row);
        });

        const conflicts = [];
        rows.forEach(row => {
            const exe = exeNameOf(row.path);
            const sameExe = byExe.get(exe) || [];
            const owner = sameExe.reduce((a, b) => (a.id <= b.id ? a : b));
            const tracked = sameExe.length <= 1 || owner.id === row.id;
            if (sameExe.length > 1 && owner.id === row.id) {
                conflicts.push(`${exe} 被多款游戏共用（${sameExe.map(g => g.name).join(' / ')}），只对「${row.name}」计时`);
            }

            const key = String(row.path);
            validKeys.add(key);
            // 已存在的项只更新基础信息，不覆盖正在运行的 session
            if (trackedGames[key]) {
                Object.assign(trackedGames[key], { id: row.id, name: row.name, exeName: exe, tracked });
                if (!trackedGames[key].isRunning) {
                    trackedGames[key].totalTime = row.total_time;
                }
            } else {
                trackedGames[key] = {
                    id: row.id,
                    name: row.name,
                    path: row.path,
                    exeName: exe,
                    tracked,
                    isRunning: false,
                    sessionId: null,
                    totalTime: row.total_time
                };
            }
        });
        Object.keys(trackedGames).forEach(oldKey => {
            if (!validKeys.has(oldKey)) delete trackedGames[oldKey];
        });
        conflicts.forEach(msg => console.warn(`⚠ 进程名冲突：${msg}`));
    });
}


/**
 * 丢弃某款游戏的追踪状态。删除游戏、或把游戏路径改到别处之后必须调用：
 * initializeTrackedGames 对已存在的项只更新 id，会保留旧的 sessionId，
 * 于是「删掉再重建同路径」之后 sessionId 指向已不存在的会话行——tick 恒 0 行、
 * 界面还显示运行中却不计时。
 */
function forgetGame(gamePath) {
    const key = String(gamePath ?? '');
    if (trackedGames[key]) delete trackedGames[key];
}


// 把「距离上一次 tick 的真实秒数」累加进 games.total_time。
// 跟着 Date.now() 走而不是写死 15：tasklist 偶尔会慢到几十秒，
// 固定 +15 会让 total_time 和 game_sessions.duration 永久性漂移。
function accrueTotalTime(game) {
    const now = Date.now();
    const increment = Math.max(0, Math.round((now - (game.lastTickAt ?? now)) / 1000));
    game.lastTickAt = now;
    if (increment === 0) return;
    game.totalTime += increment;
    db.run(`UPDATE games SET total_time = ? WHERE id = ?`, [game.totalTime, game.id], (err) => {
        if (err) console.error("Error updating total time:", err);
    });
}


// 检测后台运行的进程并实时更新时长
function detectRunningGames() {
    // tasklist 在系统繁忙时可能超过 15 秒才返回，重入会让同一段会话被并发推进
    if (detecting) return;
    detecting = true;
    const finish = () => { detecting = false; };
    try {
        // /NH：不要表头（中文 Windows 的表头是本地化的，按行号跳表头本来就脆弱）；
        // windowsHide：不闪黑框
        const tasklist = spawn('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true });
        const chunks = [];
        tasklist.stdout.on('data', (data) => {
            chunks.push(Buffer.from(data));
        });
        tasklist.on('close', (code) => {
            finish();
            if (code !== 0) {
                // 0xC0000142 之类的失败是「这一轮没拿到进程表」，不是「游戏都退出了」：
                // 直接返回，等下一轮，绝不当成进程消失去结束会话
                console.error(`Tasklist exited with code ${code}`);
                return;
            }
            try {
                const raw = Buffer.concat(chunks);
                let text;
                try {
                    // tasklist 在中文 Windows 上按 OEM 代码页（GBK）输出，
                    // 直接按 UTF-8 解码会把非 ASCII 的进程名解成乱码、永远匹配不上
                    text = new TextDecoder('gbk').decode(raw);
                } catch {
                    text = raw.toString('utf8');
                }
                const processSet = new Set(
                    text.split(/\r?\n/)
                        .map((line) => line.split('","')[0]?.replace(/"/g, '').trim().toLowerCase())
                        .filter(Boolean)
                );
                if (processSet.size === 0) {
                    // 一条进程都解析不出来 = 输出被截断或编码异常。
                    // 这时绝不能当成「所有游戏都退出了」，否则每款在跑的游戏
                    // 都会被立刻收尾，切成一串 0~15 秒的碎会话
                    console.error('tasklist 输出异常（解析不到任何进程），跳过本轮');
                    return;
                }
                Object.keys(trackedGames).forEach(key => {
                    const game = trackedGames[key];
                    // 同名 exe 的次要游戏不参与计时（tasklist 无法区分），见 initializeTrackedGames
                    if (!game.tracked) return;
                    const isRunning = processSet.has(game.exeName);
                    const label = `${game.name}(${game.exeName})`;

                    if (isRunning && !game.isRunning) {
                        game.isRunning = true;
                        startSession(game.id, (err, sessionId) => {
                            if (err) {
                                // 开不了会话就把状态退回未运行，否则这个游戏会永久卡在
                                // isRunning=true / sessionId=null，之后既不再开新会话也不再收尾
                                console.error("Error starting session:", err);
                                game.isRunning = false;
                                return;
                            }
                            console.log(`Started session for ${label}`);
                            game.sessionId = sessionId;
                            game.lastTickAt = Date.now();
                            sendRunningStatus();
                        });
                    } else if (isRunning && game.isRunning && game.sessionId) {
                        // 只推进 duration，end_time 留空表示会话仍在进行（见 database.tickSession）。
                        // 之前这里把 end_time 一起写了，`WHERE end_time IS NULL` 从第二次 tick 起
                        // 就永不命中，会话被永久冻结在 15 秒——线上所有会话都成了 0.0 小时。
                        tickSession(game.sessionId, (err, changes) => {
                            if (err) console.error("Error updating session duration:", err);
                            else if (changes === 0) console.warn(`会话 ${game.sessionId} 已不在进行中（可能被整理数据删除）`);
                        });

                        // total_time 按真实时间差累加：tasklist 偶发变慢时
                        // 固定 +15 会让它和 game_sessions.duration 永久漂移
                        accrueTotalTime(game);
                        sendRunningStatus();
                    } else if (!isRunning && game.isRunning && game.sessionId) {
                        game.isRunning = false;
                        // 收尾前先补上「最后一次 tick → 真实退出」这段：total_time 只在
                        // 运行中分支累加，不补的话每段会话都系统性少记 0~15 秒，
                        // 和 game_sessions.duration 永久差出一个量级（秒退会话更是整段漏记）
                        accrueTotalTime(game);

                        // 收尾会话：绝大多数已被 tick 推进过（endSession 只补漏，
                        // 不会覆盖已有 end_time），游戏秒退时由它补上真实的短会话
                        endSession(game.id, (err) => {
                            if (err) {
                                console.error("Error ending session:", err);
                            } else {
                                console.log(`Ended session for ${label}`);
                            }
                            game.sessionId = null;
                            sendRunningStatus();
                        });
                    }
                });
            } catch (err) {
                console.error("Error processing tasklist output:", err);
            }
        });
        tasklist.stderr.on('data', (data) => {
            console.error(`Error fetching process list: ${data.toString()}`);
        });
        tasklist.on('error', (err) => {
            finish();
            console.error("Error spawning tasklist:", err);
        });
    } catch (err) {
        finish();
        global.Notify(false, `发生了权限错误${err}\n如果频繁出现，请重启应用`);
        console.error("Error in detectRunningGames:", err);
    }
}

// 向前端发送游戏运行状态
function sendRunningStatus() {
    //if (!mainWindow || !mainWindow.webContents) return; // 添加保护性判断
    const runningStatus = Object.keys(trackedGames)
        .map(key => trackedGames[key])
        .filter(game => game.tracked)
        .map(game => ({ id: game.id, isRunning: game.isRunning }));
    //mainWindow.webContents.send('running-status-updated', runningStatus);
    ipcMain.emit('running-status-updated', null, runningStatus);  // 发送到主进程
}


// 启动检测循环，每15秒检测一次
function startGameTracking() {
    initializeTrackedGames();
    trackingTimer = setInterval(() => detectRunningGames(), 15000);
}

// 停止检测循环。替换数据库文件前必须先停：tick 仍会尝试写已关闭的库
function stopGameTracking() {
    if (trackingTimer) {
        clearInterval(trackingTimer);
        trackingTimer = null;
    }
}

/**
 * 立刻收尾所有仍在运行的会话（写 end_time + 最终 duration）。
 * 应用退出、切换数据目录、云端覆盖本地数据之前都必须调用：
 * 只靠下次启动的 closeOrphanSessions 兜底的话，这四个路径（尤其是崩溃、
 * 云端覆盖、换目录）根本走不到下一次启动，最后一次 tick 之后的时长就丢了。
 * 返回 Promise，调用方应 await 后再关库。
 */
function flushActiveSessions() {
    const pending = [];
    Object.keys(trackedGames).forEach(key => {
        const game = trackedGames[key];
        if (!game.isRunning || !game.sessionId) return;
        game.isRunning = false;
        accrueTotalTime(game);
        const label = `${game.name}(${game.exeName})`;
        pending.push(new Promise((resolve) => {
            endSession(game.id, (err) => {
                if (err) console.error(`Error flushing session for ${label}:`, err);
                else console.log(`Flushed session for ${label}`);
                game.sessionId = null;
                resolve();
            });
        }));
    });
    sendRunningStatus();
    return Promise.all(pending);
}

module.exports = {
    startGameTracking,
    stopGameTracking,
    flushActiveSessions,
    forgetGame,
    initializeTrackedGames,
    sendRunningStatus
};
