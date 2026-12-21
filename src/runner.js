// ffmpeg 변환을 한 개씩 순서대로 실행한다. 이벤트: progress, done, finished
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { buildArgs, parseProgressLine, probe } = require('./core');

const NOISE = /^(Conversion failed!|Exiting normally)/;

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

class Runner extends EventEmitter {
  constructor(jobs, preset, fps, trim) {
    super();
    Object.assign(this, { jobs, preset, fps, trim });
    this.stopped = false;
    this.proc = null;
  }

  start() {
    // 다음 틱에 시작: 호출한 쪽이 start() 응답을 먼저 처리한 뒤 이벤트를 받도록
    setImmediate(() => this._run().catch(() => {}).finally(() => this.emit('finished')));
  }

  stop() {
    this.stopped = true;
    if (this.proc && this.proc.exitCode === null) this.proc.kill();
  }

  async _run() {
    for (let i = 0; i < this.jobs.length; i++) {
      const { src, dst, skip } = this.jobs[i];
      if (skip) {
        let size = 0;
        try { size = fs.statSync(dst).size; } catch { /* 없음 */ }
        this.emit('done', { index: i, status: '건너뜀', outSize: size });
        continue;
      }
      if (this.stopped) {
        this.emit('done', { index: i, status: '중지', outSize: 0 });
        continue;
      }
      try {
        await this._convert(i, src, dst);
      } catch (e) { // 네트워크 끊김, 권한, ffmpeg 없음 등
        this._finish(i, src, dst, null, '실패', e.message || String(e));
      }
    }
  }

  async _convert(i, src, dst) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const tmp = dst.replace(/\.mp4$/i, '') + '.part.mp4';
    this.emit('progress', { index: i, ratio: 0 }); // 원본 확인(네트워크) 동안에도 "변환 중" 표시
    let total = 0;
    try { total = (await probe(src)).duration; } catch { /* 진행률만 없음 */ }
    if (this.trim !== '없음') total = total ? Math.min(total, Number(this.trim)) : Number(this.trim);
    if (this.stopped) return this._finish(i, src, dst, tmp, '중지', '');

    const args = buildArgs(src, tmp, this.preset, this.fps, this.trim);
    const errTail = [];
    const code = await new Promise((resolve, reject) => {
      const proc = spawn('ffmpeg', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      this.proc = proc;
      let outBuf = '', errBuf = '';
      proc.stdout.setEncoding('utf8');
      proc.stderr.setEncoding('utf8');
      proc.stdout.on('data', (chunk) => {
        outBuf += chunk;
        const lines = outBuf.split(/\r?\n/);
        outBuf = lines.pop();
        for (const line of lines) {
          const sec = parseProgressLine(line.trim());
          if (sec !== null && total > 0) this.emit('progress', { index: i, ratio: Math.min(Math.max(sec / total, 0), 1) });
        }
      });
      proc.stderr.on('data', (chunk) => {
        errBuf += chunk;
        const lines = errBuf.split(/\r?\n/);
        errBuf = lines.pop();
        for (const l of lines) {
          const t = l.trim();
          if (t && !NOISE.test(t)) { errTail.push(t); if (errTail.length > 3) errTail.shift(); }
        }
      });
      proc.on('error', reject);
      proc.on('close', (c) => resolve(c));
    });
    this.proc = null;

    if (code === 0) {
      try {
        fs.renameSync(tmp, dst); // 끝난 뒤 중지가 눌려도 완성본은 보존
      } catch (e) {
        return this._finish(i, src, dst, tmp, '실패', `결과 파일 이름 바꾸기 실패: ${e.message}`);
      }
      return this._finish(i, src, dst, tmp, '완료', '');
    }
    if (this.stopped) return this._finish(i, src, dst, tmp, '중지', '');
    return this._finish(i, src, dst, tmp, '실패', errTail.join(' / ') || `ffmpeg 종료 코드 ${code}`);
  }

  _finish(i, src, dst, tmp, status, error) {
    if (status !== '완료' && tmp) { try { fs.rmSync(tmp, { force: true }); } catch { /* 무시 */ } }
    let size = 0;
    if (status === '완료') { try { size = fs.statSync(dst).size; } catch { /* 무시 */ } }
    try {
      const msg = `${status}: ${path.basename(src)}${error ? ` — ${error}` : ''}${size ? ` (${(size / 1e6).toFixed(1)}MB)` : ''}`;
      fs.appendFileSync(path.join(path.dirname(dst), '_변환로그.txt'), `[${stamp()}] ${msg}\n`, 'utf8');
    } catch { /* 로그 실패는 무시 */ }
    this.emit('done', { index: i, status, outSize: size, error });
  }
}

module.exports = { Runner };
