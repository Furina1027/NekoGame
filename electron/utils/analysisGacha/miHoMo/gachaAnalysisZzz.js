const { insertGachaLogs } = require("./insertGacha");
const { getZZZUrl } = require("./getZZZUrl");
const { readGachaPage, withUrlRotation } = require("./gachaRequests");

// 定义祈愿类型映射
const GACHA_TYPE_MAP = {
    "2001": "独家频段",
    "3001": "音擎频段",
    "12001": "独家重映",
    "13001": "音擎回响",
    "1001": "常驻频段",
    "5001": "邦布频段"
};

async function fetchZzzGachaData(report = () => {}) {
    // 获取抽卡记录链接（cookie 优先，缓存兜底）
    const result = await getZZZUrl();
    if (!result.success) {
        console.error(result.message);
        return {success: result.success, message:result.message};
    }

    // 通知走 WebSocket，链接里的 authkey 等同于账号凭据，由 Notify 统一打码
    global.Notify(true, '已获取抽卡记录并复制到剪贴板');

    try {
        // 链接过期时自动换下一条候选：allRecords 每次重来，避免半轮数据重复
        const { totalFetched, totalInserted } = await withUrlRotation(
            result,
            async (gachaUrl) => {
                const allRecords = { '2001': [], '3001': [],'12001': [] ,'13001': [] , '1001': [], '5001': [] };
                const totalFetched = await fetchZzzGachaRecords(allRecords, GACHA_TYPE_MAP, gachaUrl, report);
                // 插入查询到的所有数据
                const totalInserted = await insertGachaLogs('zzz_gacha', allRecords['2001'].concat(allRecords['3001'],allRecords['12001'],allRecords['13001'], allRecords['1001'], allRecords['5001']));
                return { totalFetched, totalInserted };
            },
            report,
        );
        report(`查询到的抽卡记录: ${totalFetched} 条,成功插入: ${totalInserted} 条`);
        return { success: true, message: `查询到的抽卡记录: ${totalFetched} 条\n成功插入: ${totalInserted} 条`};
    } catch (error) {
        const message = error && error.message ? error.message : String(error);
        console.error('获取抽卡数据时出错:', message);
        report(`获取抽卡数据时出错: ${message}`);
        return { success: false, message: `获取抽卡数据时出错\n${message}` };
    }
}

async function fetchZzzGachaRecords(allRecords, GACHA_TYPE_MAP, gachaUrl, report) {
    const REQUEST_SIZE = 20;
    const MAX_EMPTY_PAGE = 2;  // 连续空页保护
    const parsedUrl = new URL(gachaUrl);

    let totalFetched = 0;

    for (const [gachaType, gachaName] of Object.entries(GACHA_TYPE_MAP)) {
        console.log(`正在获取 ${gachaName} 的祈愿记录...`);
        report(`正在获取 ${gachaName} 的祈愿记录...`);
        let page = 1;
        let endId = '0';
        let emptyPageCount = 0;

        while (true) {
            try {
                const queryParams = new URLSearchParams(parsedUrl.search);
                queryParams.set('gacha_type', gachaType);
                queryParams.set('page', page.toString());   // page 只是占位
                queryParams.set('size', REQUEST_SIZE.toString());
                queryParams.set('end_id', endId);
                // 实测带 real_gacha_type 会让绝区零静默返回空列表；缓存链接里可能自带，必须去掉
                queryParams.delete('real_gacha_type');
                queryParams.delete('begin_id');

                const urlWithParams =
                    `${parsedUrl.origin}${parsedUrl.pathname}?${queryParams.toString()}`;

                console.log(`获取 ${gachaName} 第 ${page} 页数据...`);
                report(`获取 ${gachaName} 第 ${page} 页数据...`);
                // 串行 + 限速 + 限流退避都在 gachaRequests 里统一处理
                const data = await readGachaPage(urlWithParams);
                const list = data.list;

                // === 空页处理 ===
                if (list.length === 0) {
                    emptyPageCount++;
                    if (emptyPageCount >= MAX_EMPTY_PAGE) {
                        console.log(`${gachaName} 连续空页，停止`);
                        break;
                    }
                    page++;
                    continue;
                }

                emptyPageCount = 0;

                // === 保存数据 ===
                allRecords[gachaType].push(...list);
                totalFetched += list.length;

                const lastId = list[list.length - 1].id;

                // === end_id 防死循环 ===
                if (!lastId || lastId === endId) {
                    console.warn(`${gachaName} end_id 未变化，停止翻页`);
                    break;
                }
                endId = lastId;
                page++;
            } catch (err) {
                // 链接过期 / 被限流要交给上层处理（换链接或提示稍后再试）
                if (err.code === 'GACHA_LINK_EXPIRED' || err.code === 'GACHA_RATE_LIMITED') throw err;
                console.error(`请求 ${gachaName} 第 ${page} 页失败:`, err.message);
                report(`${gachaName} 拉取失败：${err.message}`);
                break;
            }
        }
    }

    return totalFetched;
}

module.exports = { fetchZzzGachaData }
