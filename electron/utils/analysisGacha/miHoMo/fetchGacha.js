const { URL, URLSearchParams } = require('url');
const { readGachaPage } = require('./gachaRequests');

async function fetchGachaRecords(allRecords, GACHA_TYPE_MAP, gachaUrl, report = () => {}) {

    const size = 20;
    let totalFetched = 0;
    const parsedUrl = new URL(gachaUrl);

    for (const [gachaType, gachaName] of Object.entries(GACHA_TYPE_MAP)) {
        console.log(`正在获取 ${gachaName} 的祈愿记录...`);
        let page = 1;
        let endId = '0';
        let retries = 0;

        while (retries < 3) {
            try {
                const queryParams = new URLSearchParams(parsedUrl.search);
                queryParams.set("gacha_type", gachaType);
                queryParams.set("page", page.toString());
                queryParams.set("size", size.toString());
                queryParams.set("end_id", endId);

                // 动态选择接口路径
                let endpointPath = parsedUrl.pathname;
                if (['21', '22'].includes(gachaType)) {
                    endpointPath = '/common/gacha_record/api/getLdGachaLog';
                }

                const urlWithParams = `${parsedUrl.origin}${endpointPath}?${queryParams.toString()}`;

                // 串行 + 限速 + 限流退避都在 gachaRequests 里统一处理
                const data = await readGachaPage(urlWithParams);

                console.log(`获取 ${gachaName} 第 ${page} 页数据...`);
                report(`获取 ${gachaName} 第 ${page} 页数据...`);

                // 遇到空数据才判定为全部获取完毕！
                if (!data.list.length) {
                    console.log(`${gachaName} 数据已全部获取完毕。`);
                    break; // 数据抽干了，直接跳出 while，开始获取下一个卡池
                }

                // 正常拼接数据
                const fetchedRecords = data.list;
                allRecords[gachaType] = allRecords[gachaType].concat(fetchedRecords);
                totalFetched += fetchedRecords.length;

                // 更新 end_id，供下一页查询使用
                endId = fetchedRecords[fetchedRecords.length - 1].id;

                // 重置重试次数
                retries = 0;
                page++;

            } catch (err) {
                // 链接过期 / 被限流交给上层：换链接或提示稍后再试
                if (err.code === 'GACHA_LINK_EXPIRED' || err.code === 'GACHA_RATE_LIMITED') throw err;
                console.error(`请求 ${gachaName} 第 ${page} 页失败:`, err.message);
                retries++;
                if (retries >= 3) break;
            }
        }
    }
    return totalFetched;
}

module.exports = { fetchGachaRecords };
