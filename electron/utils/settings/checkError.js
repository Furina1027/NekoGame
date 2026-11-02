const {ipcMain, shell } = require('electron');
const {db} = require('../../app/database');
const dayjs = require('dayjs');
const fs = require('fs');
const path = require('path');

/**
 * 「检查与整理数据」会做 UPDATE 合并 + 多条 DELETE，全部不可逆，
 * 所以必须在第一条 db.run 之前把 neko_game.db 整体复制一份。
 * 用同步 API：调用点就在 handler 开头，不需要 await，也不会和后面
 * db.serialize 的写队列抢时序；复制失败或大小不一致一律中止。
 */
function backupDatabaseBeforeCleanup() {
    const dataFolder = process.env.NEKO_GAME_FOLDER_PATH;
    if (!dataFolder) {
        // 理论上 dataFile.js 在模块加载时已设置该环境变量；真为空时宁可继续跑，
        // 但必须在结果里明确「未备份」，不能静默当成备份过了
        console.warn('[check-errors] NEKO_GAME_FOLDER_PATH 为空，本次整理未备份数据库');
        return { ok: true, message: '警告：未获取到数据目录，本次整理没有备份数据库，无法回滚。\n' };
    }

    const sourcePath = path.join(dataFolder, 'neko_game.db');
    if (!fs.existsSync(sourcePath)) {
        return { ok: false, message: `未找到数据库文件（${sourcePath}），已中止整理，未做任何修改。` };
    }

    const backupName = `neko_game.db.bak-check-${dayjs().format('YYYYMMDD-HHmmss')}`;
    const backupPath = path.join(dataFolder, backupName);

    try {
        fs.copyFileSync(sourcePath, backupPath);
        const sourceSize = fs.statSync(sourcePath).size;
        const backupSize = fs.statSync(backupPath).size;
        if (sourceSize !== backupSize) {
            // 不完整的备份不能留着，否则用户以为有回滚点
            try {
                fs.unlinkSync(backupPath);
            } catch (cleanupError) {
                console.error('[check-errors] 删除不完整备份失败:', cleanupError.message);
            }
            return {
                ok: false,
                message: `备份文件大小不一致（原库 ${sourceSize} 字节，备份 ${backupSize} 字节），已中止整理，未做任何修改。`
            };
        }
        console.log(`[check-errors] 数据库已备份到 ${backupPath}（${backupSize} 字节）`);
        return { ok: true, message: `已备份数据库：${backupName}\n` };
    } catch (error) {
        return { ok: false, message: `备份数据库失败，已中止整理，未做任何修改：${error.message}` };
    }
}

// 合并一年前的数据
function optimizeOldSessions() {
    return new Promise((resolve, reject) => {
        const oneYearAgo = dayjs().subtract(1, 'year').format('YYYY-MM-DD HH:mm:ss');
        let mergedCount = 0; // 记录合并的条数
        let resultMessage = ""; // 用于返回合并操作的结果

        db.serialize(() => {
            // 查找一年前的数据，按游戏和日期分组，合并同一天的多条记录
            db.all(`
                SELECT game_id, DATE(start_time) AS session_date,
                       MIN(start_time) AS first_start_time,
                       MAX(end_time) AS last_end_time,
                       SUM(duration) AS total_duration,
                       COUNT(*) AS record_count
                FROM game_sessions
                WHERE start_time < ?
                GROUP BY game_id, DATE(start_time)
            `, [oneYearAgo], (err, rows) => {
                if (err) {
                    resultMessage = '查询一年前的记录时发生问题: ' + err.message;
                    reject(resultMessage);
                    return;
                }

                rows.forEach(row => {
                    const { game_id, session_date, first_start_time, last_end_time, total_duration, record_count } = row;
                    // 如果当天只有一条记录，不进行更新
                    if (record_count > 1) {
                        // 更新合并后的记录，合并同一天的记录
                        db.run(`
                            UPDATE game_sessions
                            SET start_time = ?, end_time = ?, duration = ?
                            WHERE game_id = ? AND DATE(start_time) = ?
                        `, [first_start_time, last_end_time, total_duration, game_id, session_date], (err) => {
                            if (err) {
                                resultMessage = '更新合并后的记录时发生问题: ' + err.message;
                                reject(resultMessage);
                                return;
                            }
                            console.log(`合并游戏 ${game_id} 在 ${session_date} 的记录`);
                            mergedCount++;
                        });
                    } else {
                        console.log(`跳过游戏 ${game_id} 在 ${session_date} 的记录，因为只有一条记录`);
                    }
                });

                // 删除合并前的重复记录，只保留每个游戏的第一条记录
                db.run(`
                    DELETE FROM game_sessions
                    WHERE id NOT IN (
                        SELECT MIN(id)
                        FROM game_sessions
                        WHERE start_time < ? AND start_time IS NOT NULL
                        GROUP BY game_id, DATE(start_time)
                    )
                    AND start_time < ?  -- 确保只删除一年前的记录
                `, [oneYearAgo, oneYearAgo], (err) => {
                    if (err) {
                        resultMessage = '删除重复记录时发生问题: ' + err.message;
                        reject(resultMessage);
                        return;
                    }
                    console.log('删除了合并前的重复记录');
                    resultMessage = mergedCount > 0 ? `整理了 ${mergedCount} 条旧数据\n` : "";
                    resolve(resultMessage); // 返回合并操作的结果
                });
            });
        });
    });
}

ipcMain.handle("check-errors", async () => {
    return new Promise((resolve, reject) => {
        // 先备份，再动库：后面的 DELETE/UPDATE 一旦执行就没有回滚手段。
        // 备份失败或大小不一致时直接中止，一条写操作都不执行
        const backup = backupDatabaseBeforeCleanup();
        if (!backup.ok) {
            reject(backup.message);
            return;
        }

        let resultMessage = backup.message; // 结果里要带上备份文件名，方便用户回滚
        let cacheChanges = 0;    // 记录缓存清理的条数

        db.serialize(() => {
            // 清理 2.3.18 遗留的 start_time IS NULL 残行：这些行是当初占位符
            // 少绑一个参数写进去的，没有任何可用时间戳，下面两条
            // `end_time = start_time` / `start_time = end_time` 对 NULL 都为假，
            // 不在这里删掉就会永远停留在「进行中」且 tick 恒为 0。
            // 注意：end_time IS NULL（且 start_time 非 NULL）才是真正进行中的会话，绝不能删。
            db.run(`DELETE FROM game_sessions WHERE start_time IS NULL`, [], function (err) {
                if (err) {
                    reject("清理开始时间为空的残行时发生问题：" + err.message);
                    return;
                }
                const nullRowChanges = this.changes;
                if (nullRowChanges > 0) {
                    resultMessage += `已清理 ${nullRowChanges} 条开始时间为空的残行。\n`;
                }

                // 清理 end_time < start_time 的脏数据。
                // end_time IS NULL 是正在进行中的会话，绝不能删——
                // 之前连它一起删，之后 tracker 的按 id 更新全部落空，这段时长就丢了
                db.run(`DELETE FROM game_sessions WHERE end_time IS NOT NULL AND end_time < start_time`, [], function (err) {
                    if (err) {
                        reject("检查错误时发生问题：" + err.message);
                        return;
                    }
                    const changes1 = this.changes;
                    if (changes1 > 0) {
                        resultMessage += `已整理 ${changes1} 条异常时间记录。\n`;
                    }
                    // 清理 start_time 等于 end_time 的数据（0 秒空记录）。
                    // 进行中的会话 end_time 为 NULL，与 start_time 比较为假，不受影响
                    db.run(`DELETE FROM game_sessions WHERE start_time = end_time`, [], function (err) {
                        if (err) {
                            reject("检查开始时间等于结束时间的记录时发生问题：" + err.message);
                            return;
                        }
                        const changes2 = this.changes;
                        if (changes2 > 0) {
                            resultMessage += `已整理 ${changes2} 条开始时间等于结束时间的记录。\n`;
                        }

                        // 清理重复会话记录
                        db.run(`DELETE FROM game_sessions WHERE rowid NOT IN (
                            SELECT MIN(rowid)
                            FROM game_sessions
                            GROUP BY game_id, start_time
                        )`, [], function (err) {
                            if (err) {
                                reject("检查重复数据时发生问题：" + err.message);
                                return;
                            }
                            const changes3 = this.changes;
                            if (changes3 > 0) {
                                resultMessage += `已清理 ${changes3} 条重复记录。\n`;
                            }

                            // 清理 analysis_cache 表中过期数据
                            // updated_at 存的是 Asia/Shanghai 本地墙钟（见 analysis.js），
                            // 而 SQLite 的 datetime('now') 是 UTC，直接比较会差 8 小时，
                            // 相当于把「一个月前」的边界提前，近期的缓存会被误删。
                            // 这里硬编码 +8 而不用 localtime：localtime 跟随系统时区，
                            // 用户机器不在东八区时会和写入侧（固定 Asia/Shanghai）再次错位。
                            db.run(
                                `DELETE FROM analysis_cache 
                                 WHERE updated_at < datetime('now', '+8 hours', '-1 month')`,
                                [],
                                function (err) {
                                    if (err) {
                                        reject("清理过期缓存记录时发生问题：" + err.message);
                                        return;
                                    }
                                    cacheChanges = this.changes; // 保存缓存清理的条数
                                    if (cacheChanges > 0) {
                                        resultMessage += `已清理 ${cacheChanges} 条过期缓存数据。\n`;
                                    }

                                    // 执行 optimizeOldSessions() 合并旧数据
                                    optimizeOldSessions()
                                        .then(optimizationMessage => {
                                            resultMessage += optimizationMessage;
                                            resolve(resultMessage || "没有需要整理的数据"); // 返回最终的清理信息
                                        })
                                        .catch(error => {
                                            reject("优化旧数据时发生问题：" + error);
                                        });
                                }
                            );
                        });
                    });
                });
            });
        });
    });
});


//打开数据文件夹逻辑
ipcMain.on('open-data-path', () => {
    const dataPath = process.env.NEKO_GAME_FOLDER_PATH;
    if (dataPath) {
        shell.openPath(dataPath).then(response => {
            if (response) {
                console.error("Failed to open data path:", response);
            }
        });
    } else {
        console.error("Data path not defined");
    }
});
