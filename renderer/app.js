/* global api */
const $ = (id) => document.getElementById(id);

const PRESET_INFO = {
  '범용 V2V': { ratio: '약 1/60', desc: '1080p, H.264 8bit. 대부분의 V2V 도구가 받는 형식' },
  '고화질 보관': { ratio: '약 1/45', desc: '원본 해상도, H.265 10bit. 4K를 받는 도구나 보관용' },
  '사용자 지정': { ratio: '', desc: '해상도, 코덱, 품질을 직접 정합니다' },
};

const state = {
  opts: null, folder: null, gen: 0, files: [], infos: [], checked: [],
  preset: '범용 V2V', fps: '원본', trim: '없음',
  running: false, jobRows: [], results: {}, outDir: null,
};

function fmtSize(n) {
  if (!n) return '';
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)}GB`;
  return `${(n / 1024 ** 2).toFixed(1)}MB`;
}
function fmtDur(s) {
  const t = Math.round(s); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

let toastTimer;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
}

// ── 설정 패널 ───────────────────────────────
function radioGroup(container, values, current, render, onPick) {
  container.innerHTML = '';
  for (const v of values) {
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('role', 'radio'); b.dataset.value = v;
    render(b, v);
    b.setAttribute('aria-checked', String(v === current));
    b.addEventListener('click', () => {
      if (state.running) return;
      for (const x of container.children) x.setAttribute('aria-checked', String(x === b));
      onPick(v);
    });
    container.appendChild(b);
  }
}

function buildOptions() {
  const o = state.opts;
  radioGroup($('presets'), [...o.presets, o.custom], state.preset, (b, v) => {
    b.className = 'preset';
    const info = PRESET_INFO[v] || { ratio: '', desc: '' };
    b.innerHTML = '<span class="p-name"></span><span class="p-ratio"></span><span class="p-desc"></span>';
    b.querySelector('.p-name').textContent = v;
    b.querySelector('.p-ratio').textContent = info.ratio;
    b.querySelector('.p-desc').textContent = info.desc;
  }, (v) => { state.preset = v; $('custom').hidden = v !== o.custom; refreshOut(); });
  radioGroup($('fps'), o.fps, state.fps, (b, v) => { b.textContent = v; }, (v) => { state.fps = v; refreshOut(); });
  radioGroup($('trim'), o.trim, state.trim, (b, v) => { b.textContent = v === '없음' ? '안 자름' : `${v}초`; },
    (v) => { state.trim = v; refreshOut(); });
  for (const [id, list, val] of [['res', o.res, '1080p'], ['codec', o.codecs, 'H.264']]) {
    const s = $(id);
    s.innerHTML = list.map((x) => `<option>${x}</option>`).join('');
    s.value = val;
    s.addEventListener('change', refreshOut);
  }
  $('cq').addEventListener('input', refreshOut);
}

function settings() {
  return { folder: state.folder, preset: state.preset, fps: state.fps, trim: state.trim,
    res: $('res').value, codec: $('codec').value, cq: $('cq').value };
}

async function refreshOut() {
  $('fps-hint').textContent = ['원본', '29.97'].includes(state.fps) ? ''
    : `${state.fps}fps로 바꿀 때는 프레임을 빼거나 복제합니다. 재생 시간은 그대로입니다.`;
  if (!state.folder) return updateStart();
  const seq = ++outSeq;
  const r = await api.outputDir(settings());
  if (seq !== outSeq) return; // 더 최근 요청이 있음
  showOut(r.dir || null, r.error);
}

let outSeq = 0;
function showOut(dir, error) {
  state.outDir = dir;
  $('out-path').textContent = error || dir;
  $('out-path').style.color = error ? 'var(--bad)' : '';
  updateStart();
}

function selectedRows() { return state.checked.map((c, i) => (c ? i : -1)).filter((i) => i >= 0); }

function updateStart() {
  const n = selectedRows().length;
  const btn = $('start');
  btn.disabled = state.running || !state.folder || n === 0 || !state.outDir;
  btn.textContent = !state.folder ? '변환 시작' : n === state.files.length ? `${n}개 모두 변환` : `${n}개 변환`;
}

// ── 폴더 / 목록 ───────────────────────────────
async function loadFolder(p) {
  if (state.running || !p) return;
  const r = await api.scanFolder(p);
  if (r.error) return toast(r.error);
  if (!r.files.length) return toast('이 폴더에는 영상 파일(MOV, MXF, MP4 등)이 없습니다.');
  Object.assign(state, { folder: r.folder, gen: r.gen, files: r.files, infos: [], results: {},
    checked: r.files.map(() => true) });
  $('drop').hidden = true; $('list').hidden = false; $('meter').hidden = false;
  $('folder-name').textContent = r.folder.split(/[\\/]/).pop();
  $('check-all').checked = true;
  renderRows();
  updateSummary();
  refreshOut();
}

function renderRows() {
  const tb = $('rows');
  tb.innerHTML = '';
  state.files.forEach((f, i) => {
    const tr = document.createElement('tr');
    tr.className = 'row'; tr.id = `r${i}`;
    tr.innerHTML = `<td class="c-check"><input type="checkbox" checked></td><td class="c-name"></td>
      <td class="res"></td><td class="num fps"></td><td class="num dur"></td><td class="num src"></td>
      <td class="num out-size"></td><td class="c-status"><div class="status"><span class="label">확인 중</span></div></td>`;
    tr.querySelector('.c-name').textContent = f.name;
    tr.querySelector('.c-name').title = f.path;
    tr.querySelector('.src').textContent = fmtSize(f.size);
    const cb = tr.querySelector('input');
    cb.setAttribute('aria-label', `${f.name} 변환`);
    cb.addEventListener('change', () => {
      state.checked[i] = cb.checked; tr.classList.toggle('off', !cb.checked);
      $('check-all').checked = state.checked.every(Boolean);
      updateStart(); updateSummary();
    });
    tb.appendChild(tr);
  });
}

function setStatus(i, label, { ratio = null, error = '' } = {}) {
  const st = document.querySelector(`#r${i} .status`);
  if (!st) return;
  st.className = `status s-${label.replace(/\s/g, '')}`;
  st.innerHTML = '<span class="label"></span>';
  st.querySelector('.label').textContent = label;
  if (ratio !== null) {
    const bar = document.createElement('div'); bar.className = 'prog';
    bar.innerHTML = '<i></i>'; bar.firstChild.style.width = `${Math.round(ratio * 100)}%`;
    st.prepend(bar);
    st.querySelector('.label').textContent = `${Math.round(ratio * 100)}%`;
  }
  const cell = st.parentElement;
  cell.querySelector('.err')?.remove();
  if (error) { const e = document.createElement('span'); e.className = 'err'; e.textContent = error; cell.appendChild(e); }
}

function updateSummary() {
  const total = state.files.reduce((a, f) => a + f.size, 0);
  const sel = selectedRows().reduce((a, i) => a + state.files[i].size, 0);
  $('folder-sub').textContent = `영상 ${state.files.length}개, 합계 ${fmtSize(total)}`
    + (sel !== total ? `. 선택 ${selectedRows().length}개, ${fmtSize(sel)}` : '');

  const done = Object.entries(state.results).filter(([, r]) => r.outSize);
  const src = done.reduce((a, [i]) => a + state.files[i].size, 0);
  const out = done.reduce((a, [, r]) => a + r.outSize, 0);
  $('ratio-big').classList.toggle('empty', !done.length);
  if (!done.length) {
    $('bar-src').style.width = '100%'; $('bar-out').style.width = '0';
    $('val-src').textContent = fmtSize(sel); $('val-out').textContent = '–';
    $('ratio-big').textContent = '–'; $('ratio-sub').textContent = '변환 전';
    return;
  }
  $('bar-src').style.width = '100%';
  $('bar-out').style.width = `${Math.max((out / src) * 100, 0.2)}%`;
  $('val-src').textContent = fmtSize(src); $('val-out').textContent = fmtSize(out);
  $('ratio-big').textContent = `1/${Math.round(src / out)}`;
  $('ratio-sub').textContent = `${done.length}개 기준, ${(100 - (out / src) * 100).toFixed(1)}% 줄어듦`
    + (state.lastTrim !== '없음' ? ` (앞 ${state.lastTrim}초만 변환)` : '');
}

// ── 실행 ───────────────────────────────
function setControlsLocked(locked) {
  document.querySelectorAll('.row input, #check-all, #res, #codec, #cq').forEach((x) => { x.disabled = locked; });
}

async function start() {
  const rows = selectedRows();
  if (!rows.length || state.running) return;
  // 응답 전에 상태를 먼저 잡아 둔다 (두 번 클릭 방지, 이벤트가 먼저 와도 올바른 줄에 표시)
  state.running = true; state.jobRows = rows; state.results = {}; state.lastTrim = state.trim;
  updateStart();
  const r = await api.start({ ...settings(), files: rows.map((i) => state.files[i].path),
    allFiles: state.files.map((f) => f.path) });
  if (r.error) { state.running = false; updateStart(); return toast(r.error); }
  outSeq++; showOut(r.out);
  document.body.classList.add('running');
  $('stop').hidden = false; $('stop').disabled = false;
  setControlsLocked(true);
  rows.forEach((row, k) => {
    if (state.results[row]) return; // 이미 결과가 온 줄
    setStatus(row, r.skips[k] ? '건너뜀' : '대기');
    document.querySelector(`#r${row} .out-size`).textContent = '';
  });
  updateStart(); updateSummary();
}

api.onRun((e) => {
  if (e.type === 'finished') {
    state.running = false;
    document.body.classList.remove('running');
    $('stop').hidden = true;
    setControlsLocked(false);
    const vals = Object.values(state.results);
    const ok = vals.filter((x) => x.status === '완료').length;
    const fail = vals.filter((x) => x.status === '실패').length;
    toast(`변환 끝: 완료 ${ok}개${fail ? `, 실패 ${fail}개` : ''}`);
    updateStart(); updateSummary();
    return;
  }
  const row = state.jobRows[e.index];
  if (row === undefined) return;
  if (e.type === 'progress') {
    setStatus(row, '변환 중', { ratio: e.ratio });
    if (e.ratio === 0) document.getElementById(`r${row}`).scrollIntoView({ block: 'nearest' });
    return;
  }
  state.results[row] = { status: e.status, outSize: e.outSize };
  setStatus(row, e.status, { error: e.error });
  document.querySelector(`#r${row} .out-size`).textContent = fmtSize(e.outSize);
  updateSummary();
});

api.onProbe((d) => {
  if (d.gen !== state.gen) return; // 이전 폴더의 결과
  const tr = document.getElementById(`r${d.index}`);
  if (!tr) return;
  if (d.error) { if (!state.running) setStatus(d.index, '읽기 실패', { error: d.error }); return; }
  const { info } = d;
  tr.querySelector('.res').textContent = `${info.width}×${info.height}`;
  tr.querySelector('.fps').textContent = String(Number(info.fps.toFixed(3)));
  tr.querySelector('.dur').textContent = fmtDur(info.duration);
  if (tr.querySelector('.status .label')?.textContent === '확인 중') setStatus(d.index, '');
});

// ── 이벤트 연결 ───────────────────────────────
async function pick() { const p = await api.pickFolder(); if (p) loadFolder(p); }
$('pick').addEventListener('click', pick);
$('repick').addEventListener('click', pick);
$('start').addEventListener('click', start);
$('stop').addEventListener('click', () => { api.stop(); $('stop').disabled = true; toast('현재 파일을 정리하고 멈춥니다'); });
$('open-out').addEventListener('click', async () => {
  if (!state.outDir) return toast('먼저 원본 폴더를 고르세요.');
  const r = await api.openPath(state.outDir); if (r.error) toast(r.error);
});
$('check-all').addEventListener('change', (ev) => {
  state.checked = state.checked.map(() => ev.target.checked);
  document.querySelectorAll('.row').forEach((tr) => {
    tr.querySelector('input').checked = ev.target.checked; tr.classList.toggle('off', !ev.target.checked);
  });
  updateStart(); updateSummary();
});

let dragDepth = 0;
window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; if (!state.running) document.body.classList.add('dragging'); });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
  const f = e.dataTransfer.files[0];
  if (f) loadFolder(api.pathForFile(f));
});

api.options().then((o) => { state.opts = o; buildOptions(); refreshOut(); });
