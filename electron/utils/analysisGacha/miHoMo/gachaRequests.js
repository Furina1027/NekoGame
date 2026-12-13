/**
 * 米哈游抽卡接口的通用请求层（原神 / 崩铁 / 绝区零共用）。
 *
 *  - 请求串行 + 最小间隔，避免连续翻页撞 -110；
 *  - 被限流时自动退避（最多 3 次），支持 Retry-After；
 *  - 识别链接过期（-100 / -101 / -109 / authkey 超时），抛出 GACHA_LINK_EXPIRED 供上层换链接。
 */
const { getGacha } = require('../../mihoyo/http');

const MAX_RATE_LIMIT_RETRIES = 3;
const MAX_AUTOMATIC_WAIT = 30000;

let requestInterval = 400;
let nextRequestAt = 0;
let requestQueue = Promise.resolve();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function gachaLinkExpiredError(message) {
  const error = new Error(message || '抽卡记录链接已失效，请在游戏内重新打开抽卡记录页面后重试。');
  error.code = 'GACHA_LINK_EXPIRED';
  return error;
}

function gachaRateLimitError() {
  const error = new Error('抽卡接口请求过于频繁，请稍后再试。');
  error.code = 'GACHA_RATE_LIMITED';
  return error;
}

function retryAfterMs(value) {
  if (!value) return 0;
  const seconds = Number(value);
  return Number.isFinite(seconds) ? seconds * 1000 : Math.max(0, Date.parse(value) - Date.now()) || 0;
}

/**
 * 串行请求一页抽卡记录。
 * @param {string | URL} url
 * @returns {Promise<{ list: any[] }>}
 */
function readGachaPage(url) {
  const href = String(url);
  const request = requestQueue.then(() => readPage(href));
  requestQueue = request.catch(() => {});
  return request;
}

async function readPage(href) {
  for (let retry = 0; ; retry++) {
    const wait = nextRequestAt - Date.now();
    if (wait > MAX_AUTOMATIC_WAIT) throw gachaRateLimitError();
    if (wait > 0) await sleep(wait);
    nextRequestAt = Date.now() + requestInterval;

    let data;
    let status = 200;
    let headers = {};
    try {
      data = await getGacha(href);
    } catch (error) {
      if (error.response?.status !== 429) {
        throw new Error('无法连接抽卡记录接口，请检查网络后重试。');
      }
      status = 429;
      data = error.response.data;
      headers = error.response.headers || {};
    }

    const code = Number(data?.retcode);
    if (status === 429 || code === -110) {
      requestInterval = 1000;
      const cooldown = Math.max(2000 * (retry + 1), retryAfterMs(headers['retry-after']));
      nextRequestAt = Date.now() + cooldown;
      if (retry >= MAX_RATE_LIMIT_RETRIES) throw gachaRateLimitError();
      continue;
    }
    if (code === 0 && Array.isArray(data?.data?.list)) return data.data;
    if (
      [-101, -100, -109].includes(code) ||
      (code === -1 && /auth\s*key.*(?:time\s*out|expir|invalid)|authkey.*(?:过期|失效)/i.test(data?.message || ''))
    ) {
      throw gachaLinkExpiredError();
    }
    const error = new Error(Number.isFinite(code) ? `抽卡接口返回错误 ${code}。` : '抽卡接口返回的数据格式有误。');
    error.retcode = code;
    throw error;
  }
}

/**
 * 依次验证候选链接，返回第一条能正常拉到数据的链接。
 * @param {string[]} candidates
 * @param {(url: URL) => Promise<{list: any[]}>} [loadPage] 便于测试注入
 * @returns {Promise<string>}
 */
async function selectGachaUrl(candidates, loadPage = readGachaPage) {
  const tried = new Set();
  let expired;
  for (const candidate of candidates) {
    let url;
    try {
      url = new URL(candidate);
    } catch {
      continue;
    }
    const key = url.searchParams.get('authkey');
    if (!key || tried.has(key)) continue;
    tried.add(key);
    const testUrl = new URL(url);
    // 实测带 real_gacha_type 会让绝区零静默返回空列表；缓存链接里可能自带，验证时也去掉
    testUrl.searchParams.delete('real_gacha_type');
    testUrl.searchParams.delete('begin_id');
    testUrl.searchParams.set('size', '5');
    testUrl.searchParams.set('end_id', '0');
    testUrl.searchParams.set('page', '1');
    try {
      await loadPage(testUrl);
      return url.href;
    } catch (error) {
      if (error.code !== 'GACHA_LINK_EXPIRED') throw error;
      expired = error;
    }
  }
  throw expired || new Error('没有可用的抽卡记录链接。请在游戏中打开抽卡记录页面后重试。');
}

/**
 * 用候选链接轮流执行一次抓取：链接过期时自动换下一条。
 * @template T
 * @param {{url: string, candidates?: string[]}} link
 * @param {(url: string) => Promise<T>} run
 * @param {(message: string) => void} [report]
 * @returns {Promise<T>}
 */
async function withUrlRotation(link, run, report) {
  const candidates = link.candidates && link.candidates.length ? link.candidates : [link.url];
  let gachaUrl = link.url;
  let lastError;
  for (let attempt = 0; attempt < candidates.length; attempt++) {
    try {
      return await run(gachaUrl);
    } catch (error) {
      lastError = error;
      if (error.code !== 'GACHA_LINK_EXPIRED') break;
      if (report) report('抽卡链接已失效，尝试缓存中的其他链接...');
      const remaining = candidates.filter((url) => url !== gachaUrl);
      if (!remaining.length) break;
      try {
        gachaUrl = await selectGachaUrl(remaining);
      } catch (nextError) {
        lastError = nextError;
        break;
      }
    }
  }
  throw lastError;
}

module.exports = {
  readGachaPage,
  selectGachaUrl,
  withUrlRotation,
  gachaLinkExpiredError,
  gachaRateLimitError,
};
