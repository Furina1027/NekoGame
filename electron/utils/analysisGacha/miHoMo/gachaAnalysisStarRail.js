const { getStarRailLink } = require('./getStarRailUrl');
const {fetchGachaRecords} = require("./fetchGacha");
const {withUrlRotation} = require("./gachaRequests");
const { insertGachaLogs } = require("./insertGacha");

// 定义祈愿类型映射
const GACHA_TYPE_MAP = {
    '1': '常驻跃迁',
    '2': '新手跃迁',
    '11': '角色活动跃迁',
    '12': '光锥活动跃迁',
    '21': '角色联动跃迁',
    '22': '光锥联动跃迁'
};

async function fetchStarRailGachaData(report = () => {}) {
    // 获取抽卡记录链接（崩铁基本只能走缓存）
    const result = await getStarRailLink();
    if (!result.success) {
        console.error(result.message);
        return {success: result.success, message:result.message};
    }

    // 通知走 WebSocket，链接里的 authkey 等同于账号凭据，由 Notify 统一打码
    global.Notify(true, '已获取抽卡记录并复制到剪贴板');

    try {
        // 链接过期时自动换下一条候选
        const { totalFetched, totalInserted } = await withUrlRotation(
            result,
            async (gachaUrl) => {
                const allRecords = { '1': [], '2': [], '11': [], '12': [], '21': [], '22': [] };
                const totalFetched = await fetchGachaRecords(allRecords, GACHA_TYPE_MAP, gachaUrl, report);
                // 插入查询到的所有数据
                const totalInserted = await insertGachaLogs('starRail_gacha', allRecords['1'].concat(allRecords['2'], allRecords['11'], allRecords['12'], allRecords['21'], allRecords['22']));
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

module.exports = { fetchStarRailGachaData }
