const { ipcMain, BrowserWindow, shell,app, dialog} = require('electron');
const { getGameTimeData, addGame, deleteGame, updateGame, db} = require('../database');
const {initializeTrackedGames, forgetGame} = require("../gameTracker"); // 确保导入 getGameTimeData


// 选择路径对话框
ipcMain.handle("dialog:openDirectory", async () => {
    return dialog.showOpenDialog({ properties: ["openDirectory"] });
});

// 选择图片文件对话框
ipcMain.handle("dialog:selectImageFile", async () => {
    const result = await dialog.showOpenDialog({
        properties: ["openFile"],
        filters: [
            { name: 'Images', extensions: ['jpg', 'png', 'gif'] }
        ]
    });
    if (result.canceled || result.filePaths.length === 0) {
        return null;
    }
    return result.filePaths[0];
});

// 文件选择对话框，允许选择 .exe 文件
ipcMain.handle("dialog:openFile", async () => {
    return dialog.showOpenDialog({
        properties: ["openFile"],
        filters: [
            { name: 'Executable Files', extensions: ['exe'] },
            { name: 'All Files', extensions: ['*'] }
        ]
    });
});


ipcMain.handle("load-games", async () => {
    return new Promise((resolve, reject) => {
        getGameTimeData((err, games) => {
            if (err) reject(err);
            else resolve(games);
        });
    });
});

ipcMain.handle("add-game", async (event, gameData) => {
    return new Promise((resolve, reject) => {
        addGame(gameData, (err, gameId) => {
            if (err) reject(err);
            else {
                resolve(gameId);
                initializeTrackedGames(); // 在添加新游戏后重新初始化游戏追踪
            }
        });
    });
});


// 删除游戏及相关数据
ipcMain.handle("delete-game", async (event, gameId) => {
    return new Promise((resolve, reject) => {
        // 删除前先记下路径：tracker 以路径为 key，必须显式丢掉这个游戏的追踪状态。
        // 否则「删掉再重建同路径」时旧的 sessionId 会指向已删除的会话行——
        // tick 恒更新 0 行、界面还显示运行中却不计时
        db.get(`SELECT path FROM games WHERE id = ?`, [gameId], (lookupErr, row) => {
            if (lookupErr) return reject(lookupErr);
            const gamePath = row?.path;
            deleteGame(gameId, (err) => {
                if (err) return reject(err);
                if (gamePath) forgetGame(gamePath);
                initializeTrackedGames();
                resolve();
            });
        });
    });
});

// 更新游戏数据
ipcMain.handle("update-game", async (event, gameData) => {
    return new Promise((resolve, reject) => {
        // 路径可能被改掉：改之前记下旧路径，成功后把旧条目的追踪状态丢掉，
        // 否则旧 key 会一直留在 trackedGames 里（进程名相同还会重复判定运行中）
        db.get(`SELECT path FROM games WHERE id = ?`, [gameData.id], (lookupErr, row) => {
            if (lookupErr) return reject(lookupErr);
            const oldPath = row?.path;
            updateGame(gameData, (err) => {
                if (err) return reject(err);
                if (oldPath && oldPath !== gameData.path) forgetGame(oldPath);
                initializeTrackedGames();
                resolve();
            });
        });
    });
});
