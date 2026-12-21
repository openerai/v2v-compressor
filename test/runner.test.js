const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { PRESETS } = require('../src/core');
const { Runner } = require('../src/runner');

function makeSample(file, seconds = 2) {
  execFileSync('ffmpeg', ['-v', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=size=1280x720:rate=30000/1001:duration=${seconds}`,
    '-f', 'lavfi', '-i', `sine=duration=${seconds}`,
    '-c:v', 'prores_ks', '-profile:v', '3', '-c:a', 'pcm_s24le', file], { windowsHide: true });
}

function run(jobs, { fps = '원본', trim = '없음', stopAfter } = {}) {
  return new Promise((resolve) => {
    const dones = [];
    const r = new Runner(jobs, PRESETS['범용 V2V'], fps, trim);
    r.on('progress', (e) => { if (stopAfter === 'progress') r.stop(); });
    r.on('done', (e) => dones.push(e));
    r.on('finished', () => resolve(dones));
    r.start();
    if (stopAfter === 'start') r.stop();
  });
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'v2v 테스트-'));

test('converts Korean path, writes log', async () => {
  const d = path.join(tmp(), '공통 재연 폴더');
  fs.mkdirSync(d);
  const src = path.join(d, '샘플 클립.mov');
  makeSample(src);
  const dst = path.join(d, 'out 결과', '샘플 클립.mp4');
  const [done] = await run([{ src, dst, skip: false }], { fps: '24' });
  assert.equal(done.status, '완료', done.error);
  assert.ok(fs.existsSync(dst));
  assert.ok(done.outSize > 0);
  assert.ok(fs.existsSync(path.join(path.dirname(dst), '_변환로그.txt')));
  assert.ok(!fs.existsSync(dst.replace(/\.mp4$/, '.part.mp4')));
});

test('start() emits nothing synchronously (all-skip case)', async () => {
  const d = tmp();
  const r = new Runner([{ src: path.join(d, 'a.mov'), dst: path.join(d, 'a.mp4'), skip: true }], PRESETS['범용 V2V'], '원본', '없음');
  const seen = [];
  r.on('done', () => seen.push('done'));
  const fin = new Promise((res) => r.on('finished', res));
  r.start();
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(seen, []);
  await fin;
  assert.deepEqual(seen, ['done']);
});

test('converting status is sent before ffmpeg starts', async () => {
  const d = tmp();
  const src = path.join(d, 'a.mov');
  makeSample(src, 1);
  const r = new Runner([{ src, dst: path.join(d, 'out', 'a.mp4'), skip: false }], PRESETS['범용 V2V'], '원본', '없음');
  const ratios = [];
  r.on('progress', (e) => ratios.push(e.ratio));
  await new Promise((res) => { r.on('finished', res); r.start(); });
  assert.equal(ratios[0], 0);
  assert.ok(ratios.every((x) => x >= 0 && x <= 1));
});

test('skip stays skip even after stop', async () => {
  const d = tmp();
  const dones = await run([{ src: path.join(d, 'a.mov'), dst: path.join(d, 'a.mp4'), skip: true }], { stopAfter: 'start' });
  assert.equal(dones[0].status, '건너뜀');
});

test('stop mid-conversion removes partial', async () => {
  const d = tmp();
  const src = path.join(d, 'long.mov');
  makeSample(src, 20);
  const dst = path.join(d, 'out', 'long.mp4');
  const [done] = await run([{ src, dst, skip: false }], { stopAfter: 'progress' });
  assert.equal(done.status, '중지');
  assert.ok(!fs.existsSync(dst));
  assert.ok(!fs.existsSync(path.join(d, 'out', 'long.part.mp4')));
});

test('broken source fails with a useful multi-line error', async () => {
  const d = tmp();
  const src = path.join(d, 'broken.mov');
  fs.writeFileSync(src, 'not a video');
  const dst = path.join(d, 'out', 'broken.mp4');
  const [done] = await run([{ src, dst, skip: false }]);
  assert.equal(done.status, '실패');
  assert.ok(done.error && done.error !== 'Conversion failed!');
  assert.ok(!fs.existsSync(dst));
});

test('unexpected error still finishes and continues', async () => {
  const d = tmp();
  const src = path.join(d, 'a.mov');
  makeSample(src, 1);
  const blocker = path.join(d, 'blocker');
  fs.writeFileSync(blocker, 'file, not folder');
  const dones = await run([
    { src, dst: path.join(blocker, 'a.mp4'), skip: false },
    { src, dst: path.join(d, 'ok', 'a.mp4'), skip: false },
  ]);
  assert.deepEqual(dones.map((x) => x.status), ['실패', '완료']);
  assert.ok(dones[0].error);
});
