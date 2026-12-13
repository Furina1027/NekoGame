import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import {
  extractGachaUrls,
  extractPlayerLogGachaUrl,
  findCacheDirectory,
  findGachaUrl,
  findGameDirectory,
} from './zzzCache';
import { extractGachaUrls as extractCacheLinks } from './cacheLinks';
import { selectGachaUrl } from './gachaRequests';

const v3 =
  'https://public-operation-common.mihoyo.com/common/gacha_record/api/getGachaLogV3' +
  '?game_biz=nap_cn&authkey=sample%2Btoken%3D&auth_appid=webview_gacha&timestamp=200&gacha_type=2001';
const legacy =
  'https://public-operation-nap.hoyoverse.com/common/gacha_record/api/getGachaLog' +
  '?timestamp=100&auth_appid=webview_gacha&authkey=demo&game_biz=nap_global';

async function tempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'neko-zzz-test-'));
}

test('识别新旧两代接口、保留编码后的 authkey，并拒绝无关 host', () => {
  const unrelated = v3.replace('public-operation-common.mihoyo.com', 'example.test');
  const invalid = v3.replace('game_biz=nap_cn', 'game_biz=hk4e_cn');
  const [first, second, ...rest] = extractGachaUrls([v3, legacy, unrelated, invalid].join('\0\x16'));
  expect(first.href).toBe(new URL(v3).href);
  expect(first.searchParams.get('authkey')).toBe('sample+token=');
  expect(second.href).toBe(new URL(legacy).href);
  expect(rest.length).toBe(0);
});

test('游戏搬家后仍能定位，并从活跃缓存里读最新请求', async () => {
  const temp = await tempDir();
  try {
    const game = path.join(temp, 'games', 'ZenlessZoneZero Game');
    const localLow = path.join(temp, 'LocalLow');
    const logs = path.join(localLow, 'miHoYo', '绝区零');
    const caches = path.join(game, 'ZenlessZoneZero_Data', 'webCaches');
    const older = path.join(caches, '2.44.0.0', 'Cache', 'Cache_Data');
    const current = path.join(caches, '2.56.0.0', 'Cache', 'Cache_Data');
    await Promise.all([
      fs.mkdir(older, { recursive: true }),
      fs.mkdir(current, { recursive: true }),
      fs.mkdir(logs, { recursive: true }),
    ]);
    await fs.writeFile(path.join(game, 'ZenlessZoneZero.exe'), '');
    await fs.writeFile(
      path.join(logs, 'Player.log'),
      `Direct3D 12\n[Subsystems] Discovering subsystems at path ${game.replace(/\\/g, '/')}/ZenlessZoneZero_Data/UnitySubsystems\n`,
    );
    for (const [directory, days] of [
      [older, 3],
      [current, 1],
    ] as const) {
      const time = new Date(Date.now() - days * 86400000);
      await fs.utimes(path.dirname(directory), time, time);
    }
    await fs.writeFile(path.join(current, 'data_1'), '\0' + legacy + '\0');
    await fs.writeFile(path.join(current, 'f_000023'), '\x03' + v3 + '\x02');
    await fs.writeFile(path.join(older, 'data_2'), v3.replace('timestamp=200', 'timestamp=999'));

    const found = await findGameDirectory([path.join(temp, 'missing', 'ZenlessZoneZero.exe')], localLow);
    expect(found).toBe(game);
    expect(await findCacheDirectory(found)).toBe(current);
    expect((await findGachaUrl(current)).href).toBe(new URL(v3).href);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test('活跃缓存里没有调频链接时给出可读错误', async () => {
  const temp = await tempDir();
  try {
    await fs.writeFile(path.join(temp, 'data_2'), 'no matching request');
    await expect(findGachaUrl(temp)).rejects.toThrow(/没有抽卡记录链接/);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test('Player.log 里最后一次打开的调频页面优先，且忽略伪造 host', () => {
  const page =
    'https://webstatic.mihoyo.com/nap/event/e20230424gacha-v3/index.html' +
    new URL(v3.replace('sample%2Btoken%3D', 'fresh%2Btoken%3D')).search;
  const logUrl = extractPlayerLogGachaUrl(
    [
      'web: 2 url: ' + page.replace('fresh%2Btoken%3D', 'earlier'),
      'web: 2 url: ' + page + '#/info,',
      'web: 2 url: ' + page.replace('webstatic.mihoyo.com', 'example.test'),
    ].join('\n'),
  );
  expect(logUrl?.searchParams.get('authkey')).toBe('fresh+token=');
  expect(logUrl?.host).toBe('public-operation-common.mihoyo.com');
});

test('通用缓存解析按游戏校验 game_biz 与接口路径', () => {
  const hk4e =
    'https://public-operation-hk4e.mihoyo.com/common/gacha_record/api/getGachaLog' +
    '?game_biz=hk4e_cn&auth_appid=webview_gacha&authkey=abc&lang=zh-cn';
  const hk4eLd = hk4e.replace('getGachaLog', 'getLdGachaLog');
  const hkrpg =
    'https://public-operation-hkrpg.mihoyo.com/common/hkrpg_gacha_record/api/getGachaLog' +
    '?game_biz=hkrpg_cn&auth_appid=webview_gacha&authkey=def';
  const genshin = { biz: /^hk4e_/, apiPath: /^\/common\/gacha_record\/api\/get(GachaLog|LdGachaLog)(V3)?$/ };
  const starrail = {
    biz: /^hkrpg_/,
    apiPath: /^\/common\/hkrpg_gacha_record\/api\/get(GachaLog|LdGachaLog)(V3)?$/,
  };
  expect(extractCacheLinks([hk4e, hk4eLd, hkrpg].join('\0'), genshin).map((url) => url.href)).toEqual([hk4e, hk4eLd]);
  expect(extractCacheLinks([hk4e, hkrpg].join('\0'), starrail).map((url) => url.href)).toEqual([hkrpg]);
});

test('链接过期时换下一个不同凭据，遇到网络错误则停止', async () => {
  const expired = Object.assign(new Error('expired'), { code: 'GACHA_LINK_EXPIRED' });
  const old = v3;
  const duplicate = v3 + '&page=3';
  const fresh = v3.replace('sample%2Btoken%3D', 'fresh');
  const attempts: (string | null)[] = [];
  const selected = await selectGachaUrl([old, duplicate, fresh], async (url) => {
    attempts.push(url.searchParams.get('authkey'));
    if (url.searchParams.get('authkey') !== 'fresh') throw expired;
    return { list: [] };
  });
  expect(attempts).toEqual(['sample+token=', 'fresh']);
  expect(selected).toBe(new URL(fresh).href);

  const network = new Error('network down');
  let calls = 0;
  await expect(
    selectGachaUrl([old, duplicate, fresh], async () => {
      calls++;
      throw network;
    }),
  ).rejects.toBe(network);
  expect(calls).toBe(1);
});
