import { app, BrowserWindow, dialog, Menu, shell } from 'electron';
import { once } from 'node:events';
import path from 'node:path';
import { createArenaServer } from '../server.mjs';
import { prepareData } from './storage.mjs';

let server;
let game;
const smoke = process.argv.includes('--smoke-test');

async function start() {
  const data = await prepareData(app.getAppPath(), app.getPath('userData'));
  server = createArenaServer({ ...data, localOnly: true });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;

  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { label: '竞技场', submenu: [
      { label: '打开 Bot 目录', click: () => shell.openPath(data.botsDir) },
      { label: '打开战报目录', click: () => shell.openPath(data.reportsDir) },
      { role: 'togglefullscreen' },
      { role: 'quit' },
    ] },
    { role: 'editMenu' },
  ]));

  game = new BrowserWindow({
    width: 1440, height: 900, minWidth: 860, minHeight: 560,
    backgroundColor: '#101b21',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const page = game.webContents;
  page.setWindowOpenHandler(() => ({ action: 'deny' }));
  page.on('will-navigate', event => event.preventDefault());
  page.session.setPermissionRequestHandler((_page, _permission, reply) => reply(false));
  await game.loadURL(origin);

  if (smoke) {
    // Exercise the packaged assets, worker and simulation on the native runner.
    await page.executeJavaScript(`new Promise(resolve => {
      let started = false;
      const timer = setInterval(() => {
        if (!started && !document.querySelector('#btn-play-pause').disabled) {
          document.querySelector('#btn-play-pause').click();
          started = true;
        }
        if (parseFloat(document.querySelector('#hud-time').textContent) >= 0.2) {
          clearInterval(timer);
          resolve(true);
        }
      }, 100);
    })`);
    app.quit();
  }
}

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  server?.close();
  server?.closeAllConnections();
});
if (smoke) setTimeout(() => app.exit(1), 45000).unref();
app.whenReady().then(start).catch(error => {
  if (smoke) console.error(error);
  else dialog.showErrorBox('Tank Arena 启动失败', error.message);
  app.exit(1);
});
