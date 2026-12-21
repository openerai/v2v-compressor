// 순수 로직: 프리셋, ffprobe 파싱, ffmpeg 인자 생성, 출력 경로
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const VIDEO_EXTS = new Set(['.mov', '.mp4', '.mxf', '.m4v', '.avi', '.mkv']);
const FPS_CHOICES = ['원본', '23.976', '24', '25', '29.97', '30'];
const TRIM_CHOICES = ['없음', '5', '10', '15'];
const FPS_EXPR = { '23.976': '24000/1001', '24': '24', '25': '25', '29.97': '30000/1001', '30': '30' };

const CUSTOM_NAME = '사용자 지정';
const RES_CHOICES = { '원본': null, '2160p': [3840, 2160], '1440p': [2560, 1440], '1080p': [1920, 1080], '720p': [1280, 720] };
const CODEC_CHOICES = {
  'H.264': { vcodec: 'h264_nvenc', profile: 'high', pixFmt: 'yuv420p', extra: [] },
  'H.265 10bit': { vcodec: 'hevc_nvenc', profile: 'main10', pixFmt: 'p010le', extra: ['-tag:v', 'hvc1'] },
};

function preset(name, res, codec, cq) {
  const wh = RES_CHOICES[res];
  const c = CODEC_CHOICES[codec];
  return { name, width: wh ? wh[0] : null, height: wh ? wh[1] : null, ...c, extra: [...c.extra], cq };
}

const PRESETS = {
  '범용 V2V': preset('범용 V2V', '1080p', 'H.264', 19),
  '고화질 보관': preset('고화질 보관', '원본', 'H.265 10bit', 20),
};

function customPreset(res, codec, cq) {
  const n = String(cq ?? '').trim() === '' ? NaN : Number(cq);
  if (!Number.isInteger(n) || n < 0 || n > 51) throw new Error('품질(CQ)은 0~51 사이 정수여야 합니다.');
  if (!(res in RES_CHOICES) || !(codec in CODEC_CHOICES)) throw new Error('알 수 없는 해상도/코덱입니다.');
  return preset(CUSTOM_NAME, res, codec, n);
}

function outputLabel(presetName, fps, trim) {
  let label = presetName;
  if (fps !== '원본') label += `_${fps}fps`;
  if (trim !== '없음') label += `_${trim}초`;
  return label;
}

function outputDir(inputDir, label) {
  return path.join(path.dirname(inputDir), `${path.basename(inputDir)}_V2V_${label}`);
}

function listVideos(folder) {
  return fs.readdirSync(folder, { withFileTypes: true })
    .filter((e) => e.isFile() && VIDEO_EXTS.has(path.extname(e.name).toLowerCase()) && !e.name.endsWith('.part.mp4'))
    .map((e) => path.join(folder, e.name))
    .sort((a, b) => a.localeCompare(b, 'ko', { numeric: true }));
}

function buildArgs(src, dst, p, fps, trim) {
  if (path.resolve(src).toLowerCase() === path.resolve(dst).toLowerCase()) {
    throw new Error('출력 파일이 원본과 같습니다.');
  }
  const filters = [];
  if (p.width && p.height) {
    filters.push(`scale=${p.width}:${p.height}:force_original_aspect_ratio=decrease:flags=lanczos`);
    filters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
  }
  if (fps !== '원본') filters.push(`fps=${FPS_EXPR[fps]}`);
  // 출력 옵션 -color_* 는 ffmpeg 9에서 프레임 값에 덮여 무시되므로 필터로 지정
  filters.push('setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709');
  filters.push(`format=${p.pixFmt}`);

  const args = ['-hide_banner', '-nostdin', '-y', '-i', src];
  if (trim !== '없음') args.push('-t', trim);
  args.push(
    '-map', '0:v:0', '-map', '0:a:0?', '-dn', '-sn', '-write_tmcd', '0',
    '-vf', filters.join(','),
    '-c:v', p.vcodec, '-profile:v', p.profile, '-pix_fmt', p.pixFmt,
    '-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', '-cq', String(p.cq), '-b:v', '0',
    '-spatial-aq', '1', '-temporal-aq', '1', '-bf', '3',
    ...p.extra,
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats',
    dst,
  );
  return args;
}

function parseRate(r) {
  const [n, d] = String(r || '0/1').split('/').map(Number);
  return d ? n / d : (n || 0);
}

function parseProbe(jsonText) {
  const data = JSON.parse(jsonText);
  const streams = data.streams || [];
  const videos = streams.filter((s) => s.codec_type === 'video');
  const v = videos[0] || {};
  const fmt = data.format || {};
  return {
    width: Number(v.width || 0), height: Number(v.height || 0), fps: parseRate(v.r_frame_rate),
    duration: Number(fmt.duration || 0), size: Number(fmt.size || 0),
    hasAudio: streams.some((s) => s.codec_type === 'audio'), videoStreams: videos.length,
  };
}

function probe(file) {
  return new Promise((resolve, reject) => {
    execFile('ffprobe', ['-v', 'error', '-show_entries',
      'stream=codec_type,width,height,r_frame_rate:format=duration,size', '-of', 'json', file],
    { windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).trim()));
      try { resolve(parseProbe(stdout)); } catch (e) { reject(e); }
    });
  });
}

// 출력 이름은 폴더 전체 목록 기준으로 정한다 (체크한 파일만 바뀌어도 이름이 흔들리지 않게).
// selected를 주면 그 파일들의 작업만 돌려준다.
function planJobs(files, outDir, selected = null) {
  const used = new Set();
  const all = files.map((src) => {
    const ext = path.extname(src);
    const stem = path.basename(src, ext);
    let name = `${stem}.mp4`;
    if (used.has(name.toLowerCase())) {
      const base = `${stem}_${ext.slice(1).toLowerCase()}`;
      name = `${base}.mp4`;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}_${n}.mp4`;
    }
    used.add(name.toLowerCase());
    const dst = path.join(outDir, name);
    return { src, dst, skip: fs.existsSync(dst) };
  });
  if (!selected) return all;
  const want = new Set(selected);
  return all.filter((j) => want.has(j.src));
}

function parseProgressLine(line) {
  if (!line.startsWith('out_time_us=')) return null;
  const n = Number(line.slice('out_time_us='.length));
  return Number.isFinite(n) ? n / 1e6 : null;
}

module.exports = {
  VIDEO_EXTS, FPS_CHOICES, TRIM_CHOICES, CUSTOM_NAME, RES_CHOICES, CODEC_CHOICES, PRESETS,
  customPreset, outputLabel, outputDir, listVideos, buildArgs, parseProbe, probe, planJobs, parseProgressLine,
};
