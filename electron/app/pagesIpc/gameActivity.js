/**
 * 游玩活跃度聚合（移植自上游 NekoGame 的 gameActivity.js）。
 *
 * 支持 7/30/90/180 天预设和自定义日期区间，返回逐日时长、区间内会话、
 * 连续游玩天数、最长单次会话、区间外历史时长等，供游戏库详情页展示。
 */
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

dayjs.extend(utc);
dayjs.extend(timezone);

const activityPeriods = [7, 30, 90, 180];
const MAX_PERIOD = 3660;

/**
 * 把区间内的会话按自然日聚合成出勤表。
 * @param {{id:number,start_time:string,end_time:string|null,duration:number}[]} rows
 * @param {string} today YYYY-MM-DD
 * @param {number} period 区间天数
 */
function buildActivity(rows, today, period) {
  const end = dayjs.utc(today);
  const dates = Array.from({ length: period }, (_, index) =>
    end.subtract(period - 1 - index, 'day').format('YYYY-MM-DD'),
  );
  const totals = new Map(dates.map((date) => [date, 0]));
  const sessions = [];
  let previousSeconds = 0;
  for (const row of rows) {
    const seconds = Number(row.duration);
    if (!Number.isFinite(seconds) || seconds <= 0) continue;
    const date = row.start_time.slice(0, 10);
    if (totals.has(date)) {
      totals.set(date, totals.get(date) + seconds);
      sessions.push({ ...row, date });
    } else if (date < dates[0]) {
      // 区间之前的历史时长：用于和上一周期对比
      previousSeconds += seconds;
    }
  }

  const values = [...totals.values()];
  let consecutive = 0;
  let longestStreak = 0;
  for (const seconds of values) {
    consecutive = seconds > 0 ? consecutive + 1 : 0;
    longestStreak = Math.max(longestStreak, consecutive);
  }
  const seconds = values.reduce((total, time) => total + time, 0);
  return {
    dates,
    values,
    sessions,
    seconds,
    previousSeconds,
    longestStreak,
    activeDays: values.filter((time) => time > 0).length,
    longestSession: sessions.reduce((longest, row) => Math.max(longest, row.duration), 0),
  };
}

/**
 * 校验并解析区间参数：数字预设，或 { start, end } 自定义区间。
 * @param {number|{start?:string,end?:string}} range
 * @param {string} today
 * @returns {{end:string, period:number}}
 */
function resolveActivityRange(range, today) {
  if (activityPeriods.includes(range)) return { end: today, period: range };
  const { start, end } = range || {};
  const validDay = (date) =>
    typeof date === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    dayjs.utc(date).format('YYYY-MM-DD') === date;
  const period = dayjs.utc(end).diff(dayjs.utc(start), 'day') + 1;
  if (!validDay(start) || !validDay(end) || end > today || period < 1 || period > MAX_PERIOD) {
    throw new Error(`请选择有效的时间范围（最长 ${MAX_PERIOD} 天）。`);
  }
  return { end, period };
}

/**
 * 查询某款游戏在区间内的活跃度。
 * @param {import('sqlite3').Database} db
 * @param {number} gameId
 * @param {number|{start:string,end:string}} range
 */
async function getGameActivity(db, gameId, range) {
  if (!Number.isSafeInteger(gameId) || gameId < 1) throw new Error('无效的游戏。');
  const today = dayjs().tz('Asia/Shanghai').format('YYYY-MM-DD');
  const { end, period } = resolveActivityRange(range, today);
  const current = dayjs.utc(end);
  // 多取一个周期，用于计算「较上一周期」的变化
  const firstDay = current.subtract(period * 2 - 1, 'day').format('YYYY-MM-DD');
  const afterToday = current.add(1, 'day').format('YYYY-MM-DD');
  const rows = await new Promise((resolve, reject) => {
    db.all(
      `SELECT id, start_time, end_time, duration FROM game_sessions
       WHERE game_id = ? AND start_time >= ? AND start_time < ? AND duration > 0 AND end_time >= start_time
       ORDER BY start_time DESC, id DESC`,
      [gameId, firstDay, afterToday],
      (error, found) => (error ? reject(error) : resolve(found)),
    );
  });
  return buildActivity(rows, end, period);
}

module.exports = { getGameActivity, buildActivity, resolveActivityRange };
