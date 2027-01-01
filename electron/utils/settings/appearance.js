const { ipcMain } = require('electron');
const { getSetting, setSetting } = require('../../app/database');

// 外观设置（对齐上游 NekoGame 2.4.3 的 appearance 模块）：
// 主题色（边框/强调色）与卡片、弹窗不透明度，存 settings 表 key 'appearance'。
const DEFAULT_APPEARANCE = { color: '#d5bee7', opacity: 88 };
const APPEARANCE_KEY = 'appearance';
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

function normalize(value) {
    const color = value && HEX_RE.test(value.color) ? value.color : DEFAULT_APPEARANCE.color;
    let opacity = Number(value && value.opacity);
    if (!Number.isFinite(opacity)) opacity = DEFAULT_APPEARANCE.opacity;
    opacity = Math.min(100, Math.max(40, Math.round(opacity)));
    return { color, opacity };
}

function readAppearance() {
    return new Promise((resolve) => {
        getSetting(APPEARANCE_KEY, (err, raw) => {
            if (err || !raw || raw === 'false') return resolve(DEFAULT_APPEARANCE);
            try {
                resolve(normalize(JSON.parse(raw)));
            } catch {
                resolve(DEFAULT_APPEARANCE);
            }
        });
    });
}

function registerAppearanceIpc() {
    ipcMain.handle('get-appearance', () => readAppearance());
    ipcMain.handle('set-appearance', async (_event, value) => {
        const normalized = normalize(value);
        await new Promise((resolve, reject) => {
            setSetting(APPEARANCE_KEY, JSON.stringify(normalized), (err) => (err ? reject(err) : resolve()));
        });
        return normalized;
    });
}

module.exports = { registerAppearanceIpc, DEFAULT_APPEARANCE };
