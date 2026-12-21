const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const core = require('./src/core');
const { Runner } = require('./src/runner');

let win = null;
let runner = null;
let probeGen = 0;
let quitting = false;

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1240, height: 780, minWidth: 980, minHeight: 600,
    backgroundColor: '#161A20', title: 'V2V 변환기', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  let asking = false;
  win.on('close', async (e) => {
    if (!runner) return;
    e.preventDefault(); // 변환 중에는 정리될 때까지 닫지 않음 (두 번째 X 포함)
    if (quitting || asking) return;
    asking = true;
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['중지하고 종료', '계속 변환'], defaultId: 1, cancelId: 1,
      title: '변환 중', message: '변환을 중지하고 종료할까요?', detail: '진행 중인 파일은 삭제됩니다. 이미 끝난 파일은 남습니다.',
    });
    asking = false;
    if (response !== 0) return;
    if (!runner) { if (!win.isDestroyed()) win.destroy(); return; } // 대화 상자 사이에 끝남
    quitting = true;
    const destroy = () => { if (win && !win.isDestroyed()) win.destroy(); };
    runner.once('finished', destroy);
    runner.stop();
    setTimeout(destroy, 15000);
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

const knownOutDirs = new Set();

ipcMain.handle('pick-folder', async () => {
  const res = await dialog.showOpenDialog(win, { title: '원본 영상 폴더 선택', properties: ['openDirectory'] });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('scan-folder', async (_e, folder) => {
  let stat;
  try { stat = fs.statSync(folder); } catch { return { error: '폴더를 찾을 수 없습니다.' }; }
  if (!stat.isDirectory()) folder = path.dirname(folder);
  let files;
  try { files = core.listVideos(folder); } catch (e) { return { error: `폴더를 읽을 수 없습니다: ${e.message}` }; }
  if (!files.length) return { folder, files: [] }; // 지금 보이는 폴더의 확인 작업은 계속
  const gen = ++probeGen;
  const list = files.map((f) => {
    let size = 0;
    try { size = fs.statSync(f).size; } catch { /* 무시 */ }
    return { path: f, name: path.basename(f), size };
  });
  (async () => {
    for (let i = 0; i < files.length; i++) {
      if (gen !== probeGen) return;
      try { send('probe', { gen, index: i, info: await core.probe(files[i]) }); } catch (e) { send('probe', { gen, index: i, error: e.message }); }
    }
  })();
  return { folder, gen, files: list };
});

ipcMain.handle('options', () => ({
  presets: Object.keys(core.PRESETS), custom: core.CUSTOM_NAME, fps: core.FPS_CHOICES, trim: core.TRIM_CHOICES,
  res: Object.keys(core.RES_CHOICES), codecs: Object.keys(core.CODEC_CHOICES),
}));

function resolvePreset(o) {
  if (o.preset === core.CUSTOM_NAME) {
    const p = core.customPreset(o.res, o.codec, o.cq);
    return { preset: p, name: `${o.res}_${o.codec.replace(/ /g, '')}_CQ${p.cq}` };
  }
  return { preset: core.PRESETS[o.preset], name: o.preset };
}

ipcMain.handle('output-dir', (_e, o) => {
  try {
    const { name } = resolvePreset(o);
    const dir = core.outputDir(o.folder, core.outputLabel(name, o.fps, o.trim));
    knownOutDirs.add(dir);
    return { dir };
  } catch (e) { return { error: e.message }; }
});

ipcMain.handle('start', (_e, o) => {
  if (runner) return { error: '이미 변환 중입니다.' };
  let resolved;
  try { resolved = resolvePreset(o); } catch (e) { return { error: e.message }; }
  const out = core.outputDir(o.folder, core.outputLabel(resolved.name, o.fps, o.trim));
  knownOutDirs.add(out);
  const jobs = core.planJobs(o.allFiles, out, o.files);
  runner = new Runner(jobs, resolved.preset, o.fps, o.trim);
  runner.on('progress', (e) => send('run', { type: 'progress', ...e }));
  runner.on('done', (e) => send('run', { type: 'done', ...e }));
  runner.on('finished', () => { runner = null; send('run', { type: 'finished' }); });
  runner.start();
  return { out, skips: jobs.map((j) => j.skip) };
});

ipcMain.handle('stop', () => { if (runner) runner.stop(); });

ipcMain.handle('open-path', async (_e, p) => {
  if (!knownOutDirs.has(p)) return { error: '열 수 없는 경로입니다.' };
  if (!fs.existsSync(p)) return { error: '아직 출력 폴더가 없습니다. 변환을 시작하면 만들어집니다.' };
  const err = await shell.openPath(p);
  return err ? { error: err } : {};
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
