/**
 * 米游社扫码登录
 * 参考 TeyvatGuide：
 *   src/components/pageConfig/tco-gameLogin.vue  二维码创建/轮询
 *   src/request/passportReq.ts exchangeWebToken  stoken -> cookie_token_v2 / ltoken_v2
 *
 * 注意：旧的 v1 换票接口（getCookieAccountInfoBySToken / getLTokenBySToken）
 * 已不再返回有效凭据，现在统一走 Passport V2 的 ma-cn-session/app/exchange。
 */
const crypto = require('crypto');
const { API, BBS_VERSION, PASSPORT_APP_ID, HYPCONTAINER_VERSION, PASSPORT } = require('./constants');
const { post, client } = require('./http');
const { getDeviceInfo } = require('./device');
const { randomString6 } = require('./ds');

/** Passport 换票接口使用米游社移动端 UA */
const MOBILE_UA = `Mozilla/5.0 (Linux; Android 12) Mobile miHoYoBBS/${BBS_VERSION}`;

function loginHeaders() {
  return {
    'x-rpc-device_id': getDeviceInfo('device_id'),
    'user-agent': `HYPContainer/${HYPCONTAINER_VERSION}`,
    'x-rpc-app_id': PASSPORT_APP_ID,
    'x-rpc-client_type': '3',
  };
}

/**
 * 创建登录二维码
 * @returns {Promise<{success:boolean, message?:string, ticket?:string, url?:string}>}
 */
async function createQrLogin() {
  const resp = await post(`${API.passport}/account/ma-cn-passport/app/createQRLogin`, {}, {
    headers: loginHeaders(),
  });
  if (!resp || resp.retcode !== 0) {
    return { success: false, message: `[${resp && resp.retcode}] ${resp && resp.message}` };
  }
  return { success: true, ticket: resp.data.ticket, url: resp.data.url };
}

/**
 * 查询扫码状态
 * @param {string} ticket
 * @returns {Promise<{success:boolean, status?:string, message?:string, account?:object}>}
 *   status: Created / Scanned / Confirmed / Expired
 */
async function queryQrLogin(ticket) {
  const resp = await post(`${API.passport}/account/ma-cn-passport/app/queryQRLoginStatus`, { ticket }, {
    headers: loginHeaders(),
  });
  if (!resp || resp.retcode !== 0) {
    // -106 = 二维码过期
    return { success: false, expired: resp && resp.retcode === -106, message: `[${resp && resp.retcode}] ${resp && resp.message}` };
  }
  const status = resp.data.status;
  if (status !== 'Confirmed') return { success: true, status };

  const info = resp.data.user_info || {};
  const token = (resp.data.tokens || [])[0] || {};
  const uid = info.aid == null ? '' : String(info.aid);
  return {
    success: true,
    status,
    account: {
      account_id_v2: uid,
      ltuid_v2: uid,
      stuid: uid,
      mid: info.mid == null ? '' : String(info.mid),
      cookie_token_v2: '',
      stoken: token.token || '',
      ltoken_v2: '',
      nickname: info.nickname || '',
    },
  };
}

function md5(text) {
  return crypto.createHash('md5').update(text).digest('hex');
}

/** 与 TeyvatGuide 一致：把 JSON 里几个敏感字符转成 \\u 转义，保证签名与请求体逐字节相同 */
function escapeJson(body) {
  return body.replace(/[<>&='\u2028\u2029]/g, (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
}

/**
 * 用 stoken 向 Passport V2 换取指定凭证。
 * @param {object} acc 账号（需要 stoken、mid）
 * @param {number} dstTokenType 见 PASSPORT.tokenType
 * @returns {Promise<object>} 接口原始响应
 */
async function exchangeWebToken(acc, dstTokenType) {
  if (!acc.stoken || !acc.mid) throw new Error('换票所需的 stoken 或 mid 缺失');
  const body = escapeJson(
    JSON.stringify({
      dst_token_type: dstTokenType,
      src_token: { token: acc.stoken, token_type: PASSPORT.tokenType.SToken },
      mid: acc.mid,
    }),
  );
  const time = Math.floor(Date.now() / 1000);
  const nonce = randomString6();
  const digest = md5(`salt=${PASSPORT.salt}&t=${time}&r=${nonce}&b=${body}&q=`);
  const headers = {
    accept: 'application/json',
    'content-type': 'application/json',
    DS: `${time},${nonce},${digest}`,
    'user-agent': MOBILE_UA,
    'x-rpc-app_version': BBS_VERSION,
    'x-rpc-client_type': '2',
    'x-rpc-app_id': PASSPORT.appId,
    'x-rpc-device_fp': encodeURIComponent(getDeviceInfo('device_fp')),
    'x-rpc-device_name': encodeURIComponent('PC'),
    'x-rpc-device_id': getDeviceInfo('device_id'),
    'x-rpc-device_model': encodeURIComponent('PC'),
    'x-rpc-game_biz': 'bbs_cn',
    'x-rpc-sys_version': '12',
    'x-rpc-sdk_version': PASSPORT.sdkVersion,
    'x-rpc-account_version': PASSPORT.sdkVersion,
    'x-rpc-lifecycle_id': crypto.randomUUID(),
  };
  // 直接走 client：这里的 DS 是基于原始 JSON body 单独计算的，
  // 不能用 buildHeaders 那套 query 拼串
  const resp = await client.post(`${API.passport}/account/ma-cn-session/app/exchange`, body, { headers });
  return resp.data;
}

/**
 * 用 stoken 补全 cookie_token_v2 / ltoken_v2。
 * 失败只告警：角色列表与 genAuthKey 走 stoken，不依赖这两个字段。
 * @param {object} acc
 */
async function fillCookieToken(acc) {
  try {
    const ltoken = await exchangeWebToken(acc, PASSPORT.tokenType.LToken);
    if (ltoken && ltoken.retcode === 0 && ltoken.data && ltoken.data.token && ltoken.data.token.token) {
      acc.ltoken_v2 = ltoken.data.token.token;
    } else {
      console.warn('[mihoyo/passport] 获取 ltoken_v2 失败:', ltoken && ltoken.retcode, ltoken && ltoken.message);
    }
  } catch (e) {
    console.warn('[mihoyo/passport] 获取 ltoken_v2 失败:', e.message);
  }
  try {
    const cookieToken = await exchangeWebToken(acc, PASSPORT.tokenType.CookieToken);
    if (
      cookieToken &&
      cookieToken.retcode === 0 &&
      cookieToken.data &&
      cookieToken.data.token &&
      cookieToken.data.token.token
    ) {
      acc.cookie_token_v2 = cookieToken.data.token.token;
    } else {
      console.warn(
        '[mihoyo/passport] 获取 cookie_token_v2 失败:',
        cookieToken && cookieToken.retcode,
        cookieToken && cookieToken.message,
      );
    }
  } catch (e) {
    console.warn('[mihoyo/passport] 获取 cookie_token_v2 失败:', e.message);
  }
  return acc;
}

module.exports = { createQrLogin, queryQrLogin, fillCookieToken, exchangeWebToken };
