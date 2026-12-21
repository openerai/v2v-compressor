const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const core = require('../src/core');

const SRC = path.join('Z:\\proj', '공통 재연_A', 'A001_C007.mov');
const DST = path.join('Z:\\proj', '공통 재연_A_V2V_범용 V2V', 'A001_C007.mp4');
const G = core.PRESETS['범용 V2V'];
const H = core.PRESETS['고화질 보관'];
const vf = (cmd) => cmd[cmd.indexOf('-vf') + 1];
const after = (cmd, flag) => cmd[cmd.indexOf(flag) + 1];

test('choices', () => {
  assert.deepEqual(core.FPS_CHOICES, ['원본', '23.976', '24', '25', '29.97', '30']);
  assert.deepEqual(core.TRIM_CHOICES, ['없음', '5', '10', '15']);
  assert.deepEqual(Object.keys(core.PRESETS), ['범용 V2V', '고화질 보관']);
});

test('output label and dir', () => {
  assert.equal(core.outputLabel('범용 V2V', '원본', '없음'), '범용 V2V');
  assert.equal(core.outputLabel('범용 V2V', '24', '없음'), '범용 V2V_24fps');
  assert.equal(core.outputLabel('범용 V2V', '29.97', '10'), '범용 V2V_29.97fps_10초');
  assert.equal(core.outputDir(path.join('Z:\\a', '공통 재연_A'), '범용 V2V'),
    path.join('Z:\\a', '공통 재연_A_V2V_범용 V2V'));
});

test('general command', () => {
  const cmd = core.buildArgs(SRC, DST, G, '원본', '없음');
  assert.ok(cmd.includes('h264_nvenc'));
  assert.equal(after(cmd, '-cq'), '19');
  assert.ok(cmd.includes('0:v:0'));
  assert.ok(cmd.includes('0:a:0?'));
  assert.ok(vf(cmd).includes('scale=1920:1080:force_original_aspect_ratio=decrease'));
  assert.ok(!vf(cmd).includes('fps='));
  assert.ok(!cmd.includes('-t'));
  assert.ok(cmd.includes(SRC));
  assert.equal(cmd.at(-1), DST);
});

test('color tags set via filter before format', () => {
  for (const p of [G, H]) {
    const f = vf(core.buildArgs(SRC, DST, p, '24', '없음'));
    assert.ok(f.includes('setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709'));
    assert.ok(f.indexOf('setparams') < f.indexOf('format='));
  }
});

test('fps and trim', () => {
  assert.ok(vf(core.buildArgs(SRC, DST, G, '24', '없음')).includes('fps=24'));
  assert.ok(vf(core.buildArgs(SRC, DST, G, '29.97', '없음')).includes('fps=30000/1001'));
  assert.ok(vf(core.buildArgs(SRC, DST, G, '23.976', '없음')).includes('fps=24000/1001'));
  assert.equal(after(core.buildArgs(SRC, DST, G, '원본', '10'), '-t'), '10');
});

test('archive command', () => {
  const cmd = core.buildArgs(SRC, DST, H, '원본', '없음');
  assert.ok(cmd.includes('hevc_nvenc'));
  assert.ok(cmd.includes('p010le'));
  assert.ok(cmd.includes('hvc1'));
  assert.ok(!vf(cmd).includes('scale='));
  assert.equal(after(cmd, '-cq'), '20');
});

test('same path rejected', () => {
  assert.throws(() => core.buildArgs(SRC, SRC, G, '원본', '없음'), /원본/);
});

test('custom preset', () => {
  let p = core.customPreset('1440p', 'H.265 10bit', 22);
  assert.deepEqual([p.width, p.height, p.vcodec, p.pixFmt, p.cq], [2560, 1440, 'hevc_nvenc', 'p010le', 22]);
  p = core.customPreset('원본', 'H.264', 18);
  assert.deepEqual([p.width, p.height, p.vcodec], [null, null, 'h264_nvenc']);
  assert.throws(() => core.customPreset('원본', 'H.264', 60), /CQ/);
  assert.throws(() => core.customPreset('원본', 'H.264', 'abc'), /CQ/);
});

test('planJobs skips existing and avoids same-stem collision', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v2v-'));
  const out = path.join(d, 'out');
  fs.mkdirSync(out);
  const a = path.join(d, 'a.mov'), b = path.join(d, 'b.mov'), b2 = path.join(d, 'b.mxf');
  fs.writeFileSync(path.join(out, 'a.mp4'), 'done');
  const jobs = core.planJobs([a, b, b2], out);
  assert.deepEqual(jobs, [
    { src: a, dst: path.join(out, 'a.mp4'), skip: true },
    { src: b, dst: path.join(out, 'b.mp4'), skip: false },
    { src: b2, dst: path.join(out, 'b_mxf.mp4'), skip: false },
  ]);
});

test('planJobs names stay unique even when a suffix name exists as a stem', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v2v-'));
  const files = ['A_mxf.mov', 'A.mov', 'A.mxf', 'A.MP4'].map((n) => path.join(d, n));
  const names = core.planJobs(files, path.join(d, 'out')).map((j) => path.basename(j.dst).toLowerCase());
  assert.equal(new Set(names).size, names.length, names.join(','));
});

test('planJobs names do not depend on which files are checked', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v2v-'));
  const all = ['A.mov', 'A.mxf'].map((n) => path.join(d, n));
  const full = core.planJobs(all, path.join(d, 'out'));
  const onlyMxf = core.planJobs(all, path.join(d, 'out'), [all[1]]);
  assert.equal(onlyMxf.length, 1);
  assert.equal(onlyMxf[0].dst, full[1].dst);
});

test('empty CQ rejected', () => {
  assert.throws(() => core.customPreset('원본', 'H.264', ''), /CQ/);
  assert.throws(() => core.customPreset('원본', 'H.264', '  '), /CQ/);
  assert.equal(core.customPreset('원본', 'H.264', ' 20 ').cq, 20);
});

test('parseProbe with two video streams and without audio', () => {
  const info = core.parseProbe(JSON.stringify({
    streams: [
      { codec_type: 'video', width: 3840, height: 2160, r_frame_rate: '30000/1001' },
      { codec_type: 'data' },
      { codec_type: 'video', width: 3840, height: 2160, r_frame_rate: '30000/1001' },
      { codec_type: 'audio' },
    ],
    format: { duration: '4.170833', size: '454000000' },
  }));
  assert.equal(info.videoStreams, 2);
  assert.equal(info.hasAudio, true);
  assert.equal(info.width, 3840);
  assert.ok(Math.abs(info.fps - 29.97) < 0.01);
  assert.equal(info.duration, 4.170833);
  assert.equal(info.size, 454000000);
  const noAudio = core.parseProbe(JSON.stringify({
    streams: [{ codec_type: 'video', width: 1920, height: 1080, r_frame_rate: '24/1' }],
    format: { duration: '2', size: '100' } }));
  assert.equal(noAudio.hasAudio, false);
});

test('progress line', () => {
  assert.equal(core.parseProgressLine('out_time_us=2500000'), 2.5);
  assert.equal(core.parseProgressLine('frame=12'), null);
  assert.equal(core.parseProgressLine('out_time_us=N/A'), null);
});

test('listVideos filters and sorts, ignoring .part files', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v2v-'));
  for (const n of ['b.MOV', 'a.mov', 'x.txt', 'c.part.mp4']) fs.writeFileSync(path.join(d, n), '');
  assert.deepEqual(core.listVideos(d).map((p) => path.basename(p)), ['a.mov', 'b.MOV']);
});
