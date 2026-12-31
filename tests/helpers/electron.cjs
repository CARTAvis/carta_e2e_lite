// Minimal Electron host for a real Chromium download session.
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const { renameSync } = require('node:fs');
let window;
app.whenReady().then(() => {
    window = new BrowserWindow({
        width: 1920,
        height: 1080,
        show: true,
        webPreferences: { backgroundThrottling: false },
    });
    // Electron delivers native DownloadItems instead of page downloads.
    // Publish each file only after its download has completed.
    window.webContents.session.on('will-download', (_, item) => {
        const name = path.basename(item.getFilename());
        const output = path.join(app.getPath('userData'), name);
        item.setSavePath(output + '.partial');
        item.once('done', (_, state) => {
            if (state === 'completed') renameSync(output + '.partial', output);
        });
    });
    window.loadURL('about:blank');
});
