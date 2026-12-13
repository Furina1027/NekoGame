/**
 * 会话数据变更的统一入口（移植自上游 NekoGame 的 sessionChanges.js）。
 *
 * 用独立连接 + BEGIN IMMEDIATE 写 game_sessions：
 *  - 与 tracker 的查询隔离，避免长事务互相阻塞；
 *  - 写完在同一事务里按会话表重算 games.total_time，保证汇总永远等于明细之和；
 *  - 变更后广播给所有窗口，页面可以即时刷新。
 */
const sqlite3 = require('sqlite3');
const { BrowserWindow } = require('electron');
const { db } = require('./database');

/** 按会话明细重算总时长（可追加 WHERE id = ? 限定单款游戏） */
const updateTotal = `UPDATE games SET total_time = COALESCE((
    SELECT SUM(duration) FROM game_sessions
    WHERE game_id = games.id AND duration > 0 AND end_time >= start_time
), 0)`;

/**
 * 在一个独立连接的写事务里执行一组操作。
 * @template T
 * @param {(helpers: {run: (sql: string, params?: any[]) => Promise<number>, get: (sql: string, params?: any[]) => Promise<any>}) => Promise<T>} work
 * @returns {Promise<T>}
 */
async function changeSessions(work) {
  const connection = new sqlite3.Database(db.filename);
  connection.configure('busyTimeout', 5000);
  const run = (sql, params = []) =>
    new Promise((resolve, reject) => {
      connection.run(sql, params, function (error) {
        if (error) reject(error);
        else resolve(this.changes);
      });
    });
  const get = (sql, params = []) =>
    new Promise((resolve, reject) => {
      connection.get(sql, params, (error, row) => (error ? reject(error) : resolve(row)));
    });

  try {
    await run('BEGIN IMMEDIATE');
    try {
      const value = await work({ run, get });
      await run('COMMIT');
      return value;
    } catch (error) {
      await run('ROLLBACK');
      throw error;
    }
  } finally {
    connection.close();
  }
}

/** 通知所有窗口：游玩数据已变化 */
function notifySessionsChanged() {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.webContents.isDestroyed()) window.webContents.send('game-data-updated');
  }
}

module.exports = { changeSessions, notifySessionsChanged, updateTotal };
