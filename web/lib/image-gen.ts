/**
 * 디자인 메뉴 — 이미지 생성 엔진·모델 관리 (2026-12-28, 사용자 결정: 기본 모델 SD-Turbo + Z-Image Turbo, 모델 받기는 화면에서)
 *
 * 엔진: stable-diffusion.cpp 의 sd-cli (GitHub 공식 배포판). Windows 는 Vulkan 판 — 12-28 실측에서 이 PC 내장 그래픽(Intel UHD)이
 *       CPU 보다 5~6배 빨랐음(SD-Turbo 512² 4단계 CPU 79초 → Vulkan 32초, Z-Image 512² 8단계 단계당 107초 → 18.7초).
 * 모델: SD-Turbo(빠른 시안, 5.2GB) · Z-Image Turbo(고품질 — 본체 Q3_K 3.1GB + 글 인코더 Qwen3-4B 2.5GB + FLUX VAE 0.3GB)
 * 폴더: .viz-harness.json imageGenDir(이 PC) 또는 기본 VIZ_ROOT/tools/sd (git 제외) — bin/ 엔진, models/ 모델
 * 받기: 한 번에 하나, 서버 쪽에서 받고 진행률을 기억(화면을 닫아도 계속), 끊기면 이어 받음(Range), 다 받으면 크기 확인.
 * 공개 저장소만(로그인 필요한 저장소는 안 씀). 라이선스는 모델 카드에서 확인하도록 화면에 링크.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { VIZ_ROOT } from './config';
import { readHarnessConfig } from './harness-config';

export type ImageModelId = 'sdturbo' | 'zimage' | 'inpaint' | 'upscale';

export interface ModelFile { name: string; url: string; bytes: number; }
export interface ImageModel { id: ImageModelId; label: string; role: string;
  /** Mac(Metal)에서 보여 줄 역할·시간 — 2027-01-01 MacBook M2 Pro 16GB 실측(번역 포함). role 은 Windows 내장 그래픽(Vulkan) 실측 */
  roleMac: string; card: string; files: ModelFile[]; }

const HF = 'https://huggingface.co';
export const IMAGE_MODELS: ImageModel[] = [
  {
    id: 'sdturbo', label: 'SD-Turbo', role: '빠른 시안 — 512px 기준 장당 약 30초(이 PC Vulkan)', roleMac: '빠른 시안 — 512px 4장 약 30초(Mac M2 Pro 기준)', card: `${HF}/stabilityai/sd-turbo`,
    files: [{ name: 'sd_turbo.safetensors', url: `${HF}/stabilityai/sd-turbo/resolve/main/sd_turbo.safetensors`, bytes: 5_206_982_000 }],
  },
  {
    id: 'zimage', label: 'Z-Image Turbo', role: '고품질 — 512px 약 3분, 1024×576 약 7분(이 PC Vulkan)', roleMac: '고품질 — 512px 약 50초, 1024×576 약 1분 40초(Mac M2 Pro 기준)', card: `${HF}/Tongyi-MAI/Z-Image-Turbo`,
    files: [
      { name: 'z_image_turbo-Q3_K.gguf', url: `${HF}/leejet/Z-Image-Turbo-GGUF/resolve/main/z_image_turbo-Q3_K.gguf`, bytes: 3_140_000_000 },
      { name: 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf', url: `${HF}/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf`, bytes: 2_497_000_000 },
      { name: 'ae.safetensors', url: `${HF}/Comfy-Org/z_image_turbo/resolve/main/split_files/vae/ae.safetensors`, bytes: 335_000_000 },
    ],
  },
  {
    // 12-28 사용자 결정: '칠한 곳 지우기' 전용(선택). 이 엔진에서 좁은 곳에 새 물건은 글 지시를 안 따르지만(실측), 중간 회색으로 지운 곳을 주변으로 자연스럽게 메움.
    // 라이선스 CreativeML OpenRAIL-M(상업적 사용 가능, 사용 제한 조항 적용)
    id: 'inpaint', label: 'SD 1.5 Inpainting', role: '칠한 곳 지우기(선택) — 칠한 둘레 512px 약 2분(이 PC Vulkan)', roleMac: '칠한 곳 지우기(선택) — 칠한 둘레 512px 약 30초(Mac M2 Pro 기준)', card: `${HF}/stable-diffusion-v1-5/stable-diffusion-inpainting`,
    files: [{ name: 'sd-v1-5-inpainting.ckpt', url: `${HF}/stable-diffusion-v1-5/stable-diffusion-inpainting/resolve/main/sd-v1-5-inpainting.ckpt`, bytes: 4_265_437_280 }],
  },
  {
    // 12-28 사용자 요청: 업스케일(선택). Real-ESRGAN x4plus — BSD-3-Clause(상업적 사용 가능). 공식 GitHub 배포판(SHA-256 4fa0d389…).
    // x2plus 는 이 엔진이 못 읽음(실측 'unsupported image upscaler weights') → 2배는 4배로 키운 뒤 절반으로 줄임
    id: 'upscale', label: 'Real-ESRGAN x4plus', role: '업스케일(선택) — 512×320 → 4배 약 40초, 1024×640 → 4배 약 2분 30초(이 PC Vulkan)', roleMac: '업스케일(선택) — 512×320 → 4배 약 15초, 1024×576 → 4배 약 50초(Mac M2 Pro 기준)', card: 'https://github.com/xinntao/Real-ESRGAN',
    files: [{ name: 'RealESRGAN_x4plus.pth', url: 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth', bytes: 67_040_989 }],
  },
];
export const modelById = (id: string) => IMAGE_MODELS.find((m) => m.id === id) ?? null;

export const imageGenDir = () => readHarnessConfig().imageGenDir || process.env.VIZ_IMAGE_GEN_DIR || path.join(VIZ_ROOT, 'tools', 'sd');
const exeName = process.platform === 'win32' ? 'sd-cli.exe' : 'sd-cli';

/** 엔진 실행 파일 — 우리가 푼 bin/ 우선, 예전 실측 폴더(bin-vulkan·bin-cpu)도 찾음 */
export function enginePath(): { path: string; backend: 'vulkan' | 'cpu' | 'metal' | '?' } | null {
  const dir = imageGenDir();
  for (const [sub, backend] of [['bin', '?'], ['bin-vulkan', 'vulkan'], ['bin-cpu', 'cpu']] as const) {
    const p = path.join(dir, sub, exeName);
    if (fs.existsSync(p)) {
      let b: 'vulkan' | 'cpu' | 'metal' | '?' = backend;
      if (b === '?') b = process.platform === 'darwin' ? 'metal' : fs.existsSync(path.join(dir, sub, process.platform === 'win32' ? 'ggml-vulkan.dll' : 'libggml-vulkan.so')) ? 'vulkan' : 'cpu';
      return { path: p, backend: b };
    }
  }
  return null;
}

export const modelPath = (name: string) => path.join(imageGenDir(), 'models', name);

/** 모델 하나가 다 받아졌는지 (크기가 예상의 98% 이상이면 받은 것으로 — 저장소 쪽 크기가 조금 바뀔 수 있음) */
export function modelReady(id: ImageModelId): boolean {
  const m = modelById(id);
  if (!m) return false;
  return m.files.every((f) => { try { return fs.statSync(modelPath(f.name)).size >= f.bytes * 0.98; } catch { return false; } });
}

export interface SetupStatus {
  dir: string; dirFromConfig: boolean;
  engine: { ready: boolean; path?: string; backend?: string };
  models: { id: ImageModelId; label: string; role: string; card: string; gb: number; ready: boolean; have: number }[];
  download: DownloadJob | null;
}

export function setupStatus(): SetupStatus {
  const e = enginePath();
  return {
    dir: imageGenDir(), dirFromConfig: !!readHarnessConfig().imageGenDir,
    engine: e ? { ready: true, path: e.path, backend: e.backend } : { ready: false },
    models: IMAGE_MODELS.map((m) => {
      const total = m.files.reduce((a, f) => a + f.bytes, 0);
      // 받다 멈춘 조각(.part)도 셈 — '이어 받기 (n%)'
      const size = (p: string) => { try { return fs.statSync(p).size; } catch { return 0; } };
      const have = m.files.reduce((a, f) => a + Math.min(Math.max(size(modelPath(f.name)), size(`${modelPath(f.name)}.part`)), f.bytes), 0);
      return { id: m.id, label: m.label, role: process.platform === 'darwin' ? m.roleMac : m.role, card: m.card, gb: Math.round(total / 1e8) / 10, ready: modelReady(m.id), have: Math.round((have / total) * 100) };
    }),
    download: downloads.job,
  };
}

// ── 받기 (엔진·모델) ────────────────────────────────────────────────────────
export interface DownloadJob {
  what: 'engine' | ImageModelId; by: string; startedAt: string; endedAt?: string;
  state: 'running' | 'done' | 'error' | 'canceled'; file?: string; got: number; total: number; error?: string;
}

/** 이 PC 에 맞는 엔진 배포판 이름 */
function engineAsset(names: string[]): string | null {
  const pick = (re: RegExp) => names.find((n) => re.test(n)) ?? null;
  if (process.platform === 'win32') return pick(/bin-win-vulkan-x64\.zip$/) ?? pick(/bin-win-cpu-x64\.zip$/);
  if (process.platform === 'darwin') return pick(/Darwin-macOS.*arm64\.zip$/);
  return pick(/Linux.*x86_64-vulkan\.zip$/) ?? pick(/Linux.*x86_64\.zip$/);
}

class Downloads {
  job: DownloadJob | null = null;
  private ctrl: AbortController | null = null;

  start(what: 'engine' | ImageModelId, by: string): DownloadJob | string {
    if (this.job?.state === 'running') return '다른 받기가 진행 중입니다. 끝난 뒤에 하세요.';
    if (what !== 'engine' && !modelById(what)) return '알 수 없는 모델입니다.';
    const job: DownloadJob = { what, by, startedAt: new Date().toISOString(), state: 'running', got: 0, total: 0 };
    this.job = job;
    this.ctrl = new AbortController();
    void (what === 'engine' ? this.engine(job) : this.model(job, what)).catch((e) => {
      if (job.state !== 'running') return;
      job.state = this.ctrl?.signal.aborted ? 'canceled' : 'error';
      job.error = (e as Error).message;
      job.endedAt = new Date().toISOString();
    });
    return job;
  }

  cancel(): boolean {
    if (this.job?.state !== 'running') return false;
    this.ctrl?.abort();
    return true;
  }

  /** url → dst (이어 받기). 다 받으면 expect 바이트와 비교 */
  private async fetchTo(job: DownloadJob, url: string, dst: string, expect?: number) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    try { if (expect && fs.statSync(dst).size >= expect * 0.98) return; } catch { /* 없음 */ }   // 이미 다 받은 파일
    const part = `${dst}.part`;
    let have = 0;
    try { have = fs.statSync(part).size; } catch { /* 처음 */ }
    if (expect && have >= expect) { fs.renameSync(part, dst); return; }
    const r = await fetch(url, { headers: have ? { Range: `bytes=${have}-` } : {}, redirect: 'follow', signal: this.ctrl!.signal });
    if (!r.ok && r.status !== 206) throw new Error(`받기 실패 (HTTP ${r.status}) — ${path.basename(dst)}`);
    if (have && r.status !== 206) have = 0; // 이어 받기를 안 받아 주면 처음부터
    const len = Number(r.headers.get('content-length') || 0);
    job.file = path.basename(dst);
    job.total = have + len || expect || 0;
    job.got = have;
    const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
    const reader = r.body!.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!out.write(value)) await new Promise((ok) => out.once('drain', ok));
        job.got += value.length;
      }
    } finally {
      await new Promise((ok) => out.end(ok));
    }
    const size = fs.statSync(part).size;
    if (expect && size < expect * 0.98) throw new Error(`받은 크기가 모자랍니다 (${path.basename(dst)} ${size}/${expect}) — 다시 받으면 이어 받습니다.`);
    fs.renameSync(part, dst);
  }

  private async model(job: DownloadJob, id: ImageModelId) {
    const m = modelById(id)!;
    for (const f of m.files) {
      const dst = modelPath(f.name);
      try { if (fs.statSync(dst).size >= f.bytes * 0.98) continue; } catch { /* 없음 */ }
      await this.fetchTo(job, f.url, dst, f.bytes);
    }
    job.state = 'done';
    job.endedAt = new Date().toISOString();
  }

  private async engine(job: DownloadJob) {
    const r = await fetch('https://api.github.com/repos/leejet/stable-diffusion.cpp/releases/latest', { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'NCH' }, signal: this.ctrl!.signal });
    if (!r.ok) throw new Error(`엔진 배포판 목록을 못 읽었습니다 (HTTP ${r.status})`);
    const rel = await r.json() as { tag_name: string; assets: { name: string; browser_download_url: string; size: number }[] };
    const name = engineAsset(rel.assets.map((a) => a.name));
    const asset = rel.assets.find((a) => a.name === name);
    if (!asset) throw new Error('이 PC 에 맞는 엔진 배포판을 찾지 못했습니다.');
    const dir = imageGenDir();
    const zip = path.join(dir, 'dl', asset.name);
    await this.fetchTo(job, asset.browser_download_url, zip, asset.size);
    const bin = path.join(dir, 'bin');
    fs.rmSync(bin, { recursive: true, force: true });
    fs.mkdirSync(bin, { recursive: true });
    // Windows 10+ 와 macOS 의 tar(bsdtar)는 zip 도 풂. 12-28 확인: PATH 에 Git 의 GNU tar 가 먼저 있으면 zip 을 못 풀고
    // 'E:' 를 원격 호스트로 읽어 실패(종료 128) → Windows 는 System32 의 tar.exe 를 직접, 안 되면 PowerShell Expand-Archive
    const run = (cmd: string, args: string[]) => new Promise<number | null>((ok) => {
      const p = spawn(cmd, args, { windowsHide: true });
      p.on('error', () => ok(-1));
      p.on('close', (c) => ok(c));
    });
    let code: number | null;
    if (process.platform === 'win32') {
      code = await run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', bin]);
      if (code !== 0) code = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${bin.replace(/'/g, "''")}' -Force`]);
    } else {
      code = await run('tar', ['-xf', zip, '-C', bin]);
      if (code !== 0) code = await run('unzip', ['-o', zip, '-d', bin]);
    }
    if (code !== 0) throw new Error(`압축 풀기 실패 (종료 ${code})`);
    // 압축 안에 폴더가 하나 더 있으면 한 단계 올림
    if (!fs.existsSync(path.join(bin, exeName))) {
      const sub = fs.readdirSync(bin).map((n) => path.join(bin, n)).find((p) => fs.existsSync(path.join(p, exeName)));
      if (sub) for (const n of fs.readdirSync(sub)) fs.renameSync(path.join(sub, n), path.join(bin, n));
    }
    if (!fs.existsSync(path.join(bin, exeName))) throw new Error('풀었지만 sd-cli 를 찾지 못했습니다.');
    if (process.platform !== 'win32') fs.chmodSync(path.join(bin, exeName), 0o755);
    fs.writeFileSync(path.join(bin, 'VERSION.txt'), `${rel.tag_name} ${asset.name}\n`, 'utf8');
    job.state = 'done';
    job.endedAt = new Date().toISOString();
  }
}

const g = globalThis as unknown as { __vizImageDl?: Downloads };
export const downloads: Downloads = (g.__vizImageDl ??= new Downloads());
if (Object.getPrototypeOf(downloads) !== Downloads.prototype) Object.setPrototypeOf(downloads, Downloads.prototype);

/** 업스케일 인자 — 128px 조각으로 나눠 처리(메모리 적게), tile 을 줄이면 더 적게 */
export function upscaleArgs(input: string, out: string, tile = 128): string[] {
  return ['-M', 'upscale', '--upscale-model', modelPath('RealESRGAN_x4plus.pth'), '--upscale-tile-size', String(tile), '-i', input, '-o', out];
}

/** sd-cli 인자 — 모델별 기본값(12-28 실측: SD-Turbo 4단계, Z-Image 8단계, 둘 다 cfg 1.0) */
export function sdArgs(model: ImageModelId, o: { prompt: string; width: number; height: number; seed: number; out: string; init?: string | null; strength?: number; mask?: string | null; steps?: number }): string[] {
  const a = model === 'zimage'
    ? ['--diffusion-model', modelPath('z_image_turbo-Q3_K.gguf'), '--vae', modelPath('ae.safetensors'), '--llm', modelPath('Qwen3-4B-Instruct-2507-Q4_K_M.gguf'), '--steps', String(o.steps ?? 8), '--cfg-scale', '1.0']
    : model === 'inpaint'
      // 지우기: 일반 SD 라 CFG 7.5·20단계, 사람·글자·물건이 다시 생기지 않게 부정 프롬프트.
      // --type f16: 받는 파일이 fp32(4.27GB)라 그대로면 메모리가 빠듯할 때 Vulkan 메모리 부족으로 실패(12-28 실측 — 여유 1.9GB 에서 실패, f16 은 0.8GB 에서도 87초에 성공)
      // 부정 프롬프트에 꽃병·화분·컵 등: '물건'만으로는 탁자 위를 지우면 꽃 화분을 새로 놓았음(12-28 실측) → 넣으니 빈 탁자로. --vae-tiling: 마지막 그림 풀기 메모리를 줄임
      ? ['-m', modelPath('sd-v1-5-inpainting.ckpt'), '--type', 'f16', '--vae-tiling', '--steps', String(o.steps ?? 20), '--cfg-scale', '7.5',
        '-n', 'vase, flowers, plant, pot, bowl, decoration, cup, glass, bottle, food, object, person, people, face, text, letters, watermark, logo, blurry, deformed']
      : ['-m', modelPath('sd_turbo.safetensors'), '--steps', String(o.steps ?? 4), '--cfg-scale', '1.0'];
  a.push('-p', o.prompt, '-W', String(o.width), '-H', String(o.height), '-s', String(o.seed), '-o', o.out);
  if (o.init) a.push('-i', o.init, '--strength', String(o.strength ?? 0.6));
  if (o.init && o.mask) a.push('--mask', o.mask);   // 3단계 부분 수정: 흰 곳만 다시 그림
  return a;
}
