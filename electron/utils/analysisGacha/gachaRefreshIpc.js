/**
 * 抽卡刷新的并发去重（移植自上游 NekoGame 的 gachaRefreshIpc.js）。
 *
 * 同一卡池的刷新请求只真正执行一次：重复调用复用同一个 Promise，
 * 进度同时广播给所有正在等待的窗口，避免多窗口/连点导致重复抓取和重复入库。
 */
const { ipcMain } = require('electron');

/** channel -> { pending, attach(sender) } */
const activeRefreshes = new Map();

/**
 * 注册一个可去重的刷新 IPC。
 * @param {string} channel IPC 通道名
 * @param {string} route 游戏标识，随进度一起发给渲染层
 * @param {(report: (message: string) => void) => Promise<unknown>} refresh 真正的刷新逻辑
 */
function registerGachaRefresh(channel, route, refresh) {
  ipcMain.handle(channel, (event) => {
    const current = activeRefreshes.get(channel);
    if (current) {
      current.attach(event.sender);
      return current.pending;
    }

    const senders = new Set([event.sender]);
    let latestStatus;
    const sendStatus = (sender, message) => {
      if (!sender.isDestroyed()) sender.send('gacha-records-status', message, route);
    };
    const report = (message) => {
      latestStatus = message;
      for (const sender of senders) sendStatus(sender, message);
    };

    const pending = Promise.resolve()
      .then(() => {
        report('正在获取抽卡记录...');
        return refresh(report);
      })
      .finally(() => activeRefreshes.delete(channel));
    activeRefreshes.set(channel, {
      pending,
      attach(sender) {
        senders.add(sender);
        // 后来加入的窗口立刻看到当前进度
        if (latestStatus) sendStatus(sender, latestStatus);
      },
    });
    return pending;
  });
}

module.exports = { registerGachaRefresh };
