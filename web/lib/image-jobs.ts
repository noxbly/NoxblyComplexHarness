/**
 * 디자인 메뉴 — 이미지 생성 작업 (2026-12-28, 1단계)
 *
 * 흐름: 한국어 설명 → (영어 프롬프트를 안 적었으면) Ollama 작은 모델로 영어 이미지 프롬프트로 다듬기 → 다른 Ollama 모델을 메모리에서 내림
 *       → sd-cli 로 1~4장(seed 를 하나씩 올림) → 빠른 확인(파일·크기) → 갤러리.
 * 품질: draft = SD-Turbo(빠른 시안, 긴 변 512px로 줄여 그림) · final = Z-Image Turbo(고른 크기 그대로)
 * 대기열: 한 번에 하나. 코딩 실행(runs)과 GPU·메모리를 같이 쓰므로 서로 기다림 — 실행이 돌고 있으면 이미지가 기다리고,
 *         이미지가 그려지는 동안에는 실행 대기열이 다음 실행을 시작하지 않음(runs.ts pump 의 __vizImageBusy 확인).
 * 생성 중에는 PC 절전을 막음(Windows — 12-28 회귀 시험 중 절전으로 3시간이 멈춘 일).
 * 보관: RUNS_DIR/images/<id>/ job.json·img-N.png (파일만, DB 에는 안 넣음)
 * 12-28 사용자 요청: 관리자별로 자기가 만든 그림만 — 목록·그림 파일·작업 조회·참고로 쓰기·이어서 수정 모두 만든 사람(job.by)만(전체 관리자 포함).
 *   남의 작업은 있는지도 알리지 않음(404). 대기열은 함께 쓰므로 '다른 관리자 작업 n건 기다리는 중' 만 알려 줌.
 *
 * 2단계(12-28): 참고 이미지 — 올린 그림이나 갤러리 그림을 ref.png 로 복사해 sd-cli --init-img·--strength 로 그림(img2img, 비전 모델 없이).
 *   strength = 다시 그리는 정도(낮을수록 참고 그림을 많이 따름). 엔진은 단계 수 × strength 만큼만 그림(실측 SD-Turbo 4→3단계 24초, Z-Image 8→5단계 108초).
 *   '고품질로'도 시안을 참고 이미지로 넘겨 구도를 살림(1단계는 같은 seed 로 다른 모델이 처음부터 그려 구도가 바뀌었음).
 *   디자인 프리셋 공유: 프롬프트 화면과 같은 프리셋(lib/design-presets.ts)의 image 화풍을 영어 프롬프트 끝에 붙이고, '결과에 넣을 이미지로' 때 같은 프리셋을 넘김.
 *
 * 3단계(12-28): 이어서 수정 — 갤러리 그림(img-N.png)을 parent 로, 같은 모델·같은 크기·같은 화풍으로 새 지시를 더해 다시 그림.
 *   whole = 전체를 조금·보통·많이(strength 0.35·0.5·0.7). 시간대·계절·날씨를 바꾸는 지시는 '보통'으론 안 바뀌어(실측: 밤 지시에 낮 그대로) 최소 0.7.
 *   mask = 붓으로 칠한 곳만(sd-cli --mask) — 새로 그려 넣기 0.9 / 자연스럽게 섞기 0.75.
 *   부분 수정은 엔진 결과를 그대로 쓰지 않고 서버가 합성: 칠한 곳 바깥은 원본 픽셀 그대로(엔진은 VAE 를 거쳐 바깥도 조금 바뀜 — 실측 평균 차 2.8~5.7 → 합성 후 0),
 *   칠한 곳 안쪽 가장자리(긴 변의 3%)를 원본에서 새 그림으로 서서히(smoothstep) — 그냥 쓰면 바탕을 새로 그린 둥근 테가 보임
 *   (실측 비교: 1.2% 바깥 섞기·가장자리 색 맞춤은 테가 남고, 6% 는 새 물건까지 흐려짐).

 *   erase = 칠한 곳 지우기(12-28 사용자 결정) — SD 1.5 Inpainting 전용 모델. 칠한 둘레만 잘라 긴 변 512 로 줄이고, 칠한 곳(조금 넓힘)을 정확한 중간 회색(128)으로
 *   지워서 넘김(diffusers 와 같은 방식 — 안 지우면 원래 물건을 다시 그리고, 둘레색·흐림으로 채우면 그 테두리를 따라 '유리 원'을 그림, 12-28 실측) → 되돌려 키워 원본에 붙임.
 *   upload = 올린 사진(12-28 사용자 요청) — 그리지 않고 갤러리에 '올린 사진' 작업으로 바로 넣어 이어서 수정·지우기·참고로 쓰기·결과에 넣기를 똑같이 씀.
 *   긴 변 1024 이하로 줄이고 가로·세로를 64px 단위로 가운데 자름(엔진 크기 단위 — SD-Turbo 64px). 긴 변 640 이상이면 고품질(Z-Image)로, 작으면 시안(SD-Turbo)으로 고침.
 *   업스케일(12-28) — Real-ESRGAN x4plus 로 4배(128px 조각씩), 2배는 4배를 절반으로 줄임. 원본 긴 변 1024 까지(결과 최대 4096).
 *   키운 그림은 내보내기용 — 수정·지우기·참고로 쓰기는 키우기 전 그림에서(4096px 는 그리기 엔진·붓 화면에 너무 큼).
 *   ⚠️ 마스크가 있으면 엔진이 단계를 줄이지 않아 처음부터 그릴 때와 시간이 같음(실측 SD-Turbo 20초, Z-Image 512² 2분 25초~3분, 1024×640 7분 26초).
 */
import { isCloudName } from './model-catalog';
import { isCloudTag, type OllamaTag } from './ollama-http';
import { ChildProcess, spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { OLLAMA_URL, RUNS_DIR } from './config';
import { harnessDefaults } from './env';
import { roomForAccurate } from './memory';
import { presetById } from './design-presets';
import { enginePath, ImageModelId, modelReady, sdArgs, upscaleArgs } from './image-gen';
import { blurAlpha, cropRaster, decodePng, encodePng, maskAlpha, Raster, resizeBilinear } from './png-lite';
import { imageSize, sniff } from './run-assets';
import { loadedModels, unloadOthers } from './ollama-mem';
import { clip, notifyDone } from './notify';

export const IMAGES_DIR = path.join(RUNS_DIR, 'images');
export const IMAGE_ID_RE = /^img-\d{8}-\d{6}-[a-z0-9]{4}$/;

/** 크기 프리셋 — 64 의 배수(엔진 요구). draft 는 긴 변을 512 로 줄여 그림 */
export const IMAGE_SIZES = {
  square: { label: '정사각', w: 512, h: 512 },
  wide: { label: '가로 배경 16:9', w: 1024, h: 576 },
  sns: { label: 'SNS 공유(약 1.9:1)', w: 1024, h: 512 },
  tall: { label: '세로 9:16', w: 576, h: 1024 },
} as const;
/** 'ref' = 참고 이미지 비율을 따름(긴 변: 시안 512·고품질 1024) */
export type ImageSize = keyof typeof IMAGE_SIZES | 'ref';

/** 참고 정도 — strength(다시 그리는 정도) */
export const REF_STRENGTHS = { close: 0.4, normal: 0.6, loose: 0.8 } as const;
/** 칠한 곳 지우기 프롬프트 — 주변 바탕으로 메우게(새 물건은 부정 프롬프트로 막음, lib/image-gen.ts sdArgs inpaint) */
const ERASE_PROMPT = 'empty, nothing there, clean plain surface and background matching the surroundings, photo';

/** 이어서 수정(전체) — 바꾸는 정도 */
export const EDIT_STRENGTHS = { little: 0.35, normal: 0.5, much: 0.7 } as const;
/** 부분 수정 — 새로 그려 넣기(없는 물건)·자연스럽게 섞기(있는 것의 색·모양). 12-28 실측: 0.75 는 테 없이 섞이지만 새 물건은 거의 안 생김 */
export const MASK_STRENGTHS = { new: 0.9, blend: 0.75 } as const;
/** 시간대·계절·날씨를 바꾸는 전체 수정의 최소 strength */
const GLOBAL_CHANGE_MIN = 0.7;
/** 시안 → 고품질로: 구도는 살리고 고품질 모델이 세부를 새로 그리게 */
export const FINAL_FROM_DRAFT_STRENGTH = 0.7;
const REF_MAX_BYTES = 8 * 1024 * 1024;

export interface ImageJob {
  id: string; by: string; createdAt: string; startedAt?: string; endedAt?: string;
  state: 'queued' | 'running' | 'done' | 'error' | 'canceled';
  prompt: string; promptEn: string | null; promptAuto: boolean;
  /** 번역한 모델(2027-01-01) — 메모리에 따라 9b·7b */
  translator?: string;
  quality: 'draft' | 'final'; model: ImageModelId; size: ImageSize; width: number; height: number;
  seed: number; count: number;
  /** 고품질로 다시 그리기: 원래 시안 작업·번호 */
  fromJob?: string | null; fromIndex?: number | null;
  /** 2단계: 참고 이미지(작업 폴더의 ref.png|jpg) — from = 갤러리에서 고른 그림('<작업>/<파일>'), name = 올린 파일 이름 */
  ref?: { file: string; w: number; h: number; from?: string | null; name?: string | null } | null;
  strength?: number | null;
  /** 2단계: 디자인 프리셋 id 와 붙인 화풍 */
  preset?: string | null; style?: string | null;
  /** 3단계: 이어서 수정 — parent = '<작업 id>/img-N.png'(ref.png 로 복사됨), base = 원래 그림의 영어 프롬프트, mask = 칠한 곳(mask.png) */
  parent?: string | null; edit?: { kind: 'whole' | 'mask' | 'erase'; instruction: string } | null; base?: string | null; mask?: string | null; maskPct?: number | null;
  /** 시간대·계절·날씨 지시라 strength 를 올렸음 */
  strengthAuto?: boolean;
  /** 메모리 부족으로 다시 시도한 횟수(12-28) */
  retried?: number;
  /** 올린 사진(12-28) — 원래 파일 이름·원래 크기 */
  uploaded?: { name: string | null; w0: number; h0: number; desc?: string | null } | null;
  /** 업스케일(12-28) — 배수. parent·ref 는 키운 원래 그림 */
  upscale?: { scale: 2 | 4 } | null;
  /** 올린 사진의 설명(사용자가 이어서 수정 창에 적음) — 그릴 때 영어로 바꿔 '원래 설명'(base)으로 씀 */
  photoDesc?: string | null;
  /** 수정 뒤 그림 전체를 설명하는 프롬프트(바뀐 모습 + 원래 설명) — '고품질로'·다음 수정의 원래 설명으로 씀 */
  scene?: string | null;
  stage?: string; step?: number; steps?: number; current?: number;
  images: { file: string; seed: number; sec: number; bytes: number }[];
  freed?: string[]; error?: string; sec?: number;
}

// 막을 요청 낱말(성인물·실존 인물 흉내 등) — 그림으로 만들지 않음
const BLOCK = /(누드|나체|알몸|야한|성인물|포르노|섹스|nude|naked|nsfw|porn|sex|hentai|딥페이크|deepfake)/i;

const jobDir = (id: string) => path.join(IMAGES_DIR, id);
function newId() {
  const d = new Date(); const p = (n: number) => String(n).padStart(2, '0');
  return `img-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${crypto.randomBytes(2).toString('hex')}`;
}

/** Windows 절전 막기 — 작은 PowerShell 프로세스가 SetThreadExecutionState 를 잡고 있다가 끝나면 죽음 */
function keepAwake(): () => void {
  if (process.platform !== 'win32') return () => {};
  const ps = '$s=Add-Type -Name P -Namespace W -PassThru -MemberDefinition \'[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);\'; while($true){ [void]$s::SetThreadExecutionState(0x80000041); Start-Sleep 30 }';
  let p: ChildProcess | null = null;
  try { p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, stdio: 'ignore' }); } catch { p = null; }
  return () => { try { p?.kill(); } catch { /* 이미 끝남 */ } };
}

const ACCURATE = /^qwen3\.5:9b/i;

/**
 * 번역에 쓸 모델 — 설치된 범용 모델(qwen2.5vl·qwen2.5/3·llama3·gemma, 8B 이하)이 있으면 그것, 없으면 사다리의 Ollama 모델 중 8B 이하 가장 큰 것.
 * 12-28 실측: 3b 코딩 모델은 장미→국화·해바라기→수국 등 7개 중 3개를 틀림, 7b 코딩 모델은 수정 지시는 맞지만 사진 설명에서
 * '나무 퍼걸러'→'palm trees', '야자수'→'yew tree'. 범용 qwen2.5vl:7b 는 '나무 퍼걸러'→'wooden pergola', 덧붙이는 말 없음(시간은 비슷).
 * 번역이 틀리면 그림이 통째로 틀리므로 정확한 쪽을 씀. keep_alive 0 이라 그리기 전에 메모리에서 내려감.
 * 2027-01-01: 메모리가 넉넉하면 qwen3.5:9b — 설명 16개 중 맞은 것 13개(7b 는 6~7개: 갈매기→까마귀, 까치→솔개, 고등어→장어). 메모리 8.9GB(7b 5.3GB).
 * 돌려주는 것은 시도할 차례 — 9b 가 실패하면(메모리 부족 등) 7b 로.
 */
async function translatorModels(): Promise<string[]> {
  const size = (m: string) => Number(m.match(/[:-](\d+(?:\.\d+)?)b\b/i)?.[1] ?? NaN);
  try {
    const r = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(5000) });
    const names = ((await r.json()) as { models?: OllamaTag[] }).models?.filter((m) => !!m.name && !isCloudTag(m)).map((m) => m.name) ?? [];
    const general = names.filter((n) => /^(qwen2\.5vl|qwen2\.5|qwen3|llama3|gemma)/i.test(n) && !/coder/i.test(n) && size(n) <= 8).sort((x, y) => size(y) - size(x));
    const best = roomForAccurate() ? names.find((n) => ACCURATE.test(n)) : undefined;
    const order = [best, general[0]].filter((n): n is string => !!n);
    if (order.length) return order;
  } catch { /* Ollama 목록 실패 — 사다리로 */ }
  const ms = harnessDefaults().ladder.filter((m) => m.startsWith('ollama/') && !isCloudName(m)).map((m) => m.slice('ollama/'.length));
  const fit = ms.filter((m) => size(m) <= 8).sort((x, y) => size(y) - size(x));
  return [fit[0] ?? ms[0]].filter(Boolean);
}

/** 쓸 수 있는 영어 번역인지 — 길이로 보면 안 됨('귀여운 고양이' → 'Cute cat' 8자가 버려져 한국어로 그렸음, 2027-01-01). 한글·한자·가나가 남으면 실패 */
const usableEnglish = (t: string) => /[A-Za-z]{2}/.test(t) && !/[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u9fff\uac00-\ud7a3]/.test(t);
const NO_ENGLISH = '설명을 영어로 바꾸지 못해 그리지 않았습니다(이 모델은 한국어를 이해하지 못해 엉뚱한 그림이 나옴). Ollama 가 켜져 있고 번역할 모델이 있는지 확인하거나, 설명을 영어로 적어 주세요.';

/**
 * 한국어 설명 → 영어 이미지 프롬프트 (두 번 해도 안 되면 null). edit = 수정 지시('밤으로 바꿔')를 바뀐 뒤 모습의 묘사로.
 * 12-28: 지시문에 구체적인 보기(아침·야자수·눈 내리는 겨울 등)를 넣으면 그 낱말이 결과에 새어 들어가(사진 설명에 없는 야자수·morning·sunny) 보기를 모두 뺌.
 */
async function toEnglish(prompt: string, edit = false): Promise<{ text: string; auto: boolean; model?: string } | null> {
  if (!/[가-힣]/.test(prompt)) return { text: prompt, auto: false };
  const models = await translatorModels();
  if (!models.length) return null;
  const askDefault = edit
    ? `This Korean text is an edit instruction for an existing image. Rewrite it in English as a short image description of what should be visible after the edit. ` +
      `Translate plant, flower, animal and object names literally. Write ONLY what the Korean says — do not add any object, person, place, weather, lighting or mood it does not mention. ` +
      `No verbs like change or make. Comma-separated phrases only, one line, at most 6 short phrases.\n\nKorean: ${prompt}`
    : `Translate this Korean image description into one English prompt for an image generation model (Stable Diffusion style).\n` +
      `Rules: translate every word exactly and keep EVERY object, place, time of day, weather, color and style that the Korean mentions. ` +
      `Do NOT add anything the Korean does not mention (no extra objects, plants, time of day, weather, lighting or mood). ` +
      `Translate plant, flower, animal and object names literally. Write comma-separated phrases: main subject first. ` +
      `No real people's names, no text or letters in the image. Answer with the prompt only, one line, at most 60 words.\n\nKorean: ${prompt}`;
  // 9b 는 위 설명 지시문의 금지 목록을 'no plants, no people…' 로 따라 적고, 그러면 그림에 오히려 식물이 생김(2027-01-01 실측) → 짧은 지시문.
  // 수정은 짧게 하면 없는 말을 덧붙여서 위 지시문 그대로. 대신 '아침으로'를 아침 식사로 옮겨서, 먹는 얘기가 아니면 시간대임을 입력에 적어 줌(지시문에 적으면 답이 한국어로 나옴)
  const askAccurate = edit
    ? /식사|밥|먹|음식|요리|메뉴|반찬|차려|차리/.test(prompt) ? askDefault
      : askDefault.replace(`Korean: ${prompt}`, () => `Korean: ${prompt.replace(/아침/g, '아침(morning)').replace(/점심/g, '점심(noon)').replace(/저녁/g, '저녁(evening)')}`)
    : `Translate this Korean image description into English. Translate only what is written: keep every object, number, color, place, time, weather and style, and add nothing. ` +
      `Use the exact English names of plants, animals, foods and Korean things. Never write a real person's name: write 'a person' instead. ` +
      `Output only the translation as short comma-separated phrases on one line.\n\nKorean: ${prompt}`;
  for (let i = 0; i < 2; i++) {
    const model = models[i] ?? models[0];
    const accurate = ACCURATE.test(model);
    try {
      const r = await fetch(`${OLLAMA_URL}/api/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, prompt: accurate ? askAccurate : askDefault, stream: false, keep_alive: 0, ...(accurate ? { think: false } : {}) /* 생각 모드면 답이 비어 옴 */, options: { temperature: 0.2, num_predict: 160 } }), signal: AbortSignal.timeout(180_000) });
      const j = await r.json() as { response?: string };
      let t = String(j.response ?? '').replace(/^["'\s]+|["'\s]+$/g, '').split('\n')[0].replace(/^prompt:\s*/i, '').trim();
      // 수정 지시는 앞 6마디까지 — 12-28 실측: 7b 가 '눈 내리는 겨울'에 벽난로·코코아·장갑까지 붙임
      if (edit) t = t.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 6).join(', ');
      if (usableEnglish(t)) return { text: t.slice(0, 600), auto: true, model };
    } catch {
      // Ollama 에 닿지 않음·시간 초과 — 다른 모델이 남았으면 그것으로
      if (i + 1 >= models.length) return null;
    }
  }
  return null;
}

/**
 * 이어서 수정 프롬프트 = '바뀔 모습, 원래 설명' — 원래 설명에서 지시와 부딪히는 말(시간대·계절·날씨)은 뺌.
 * 12-28 확인: 그냥 붙이면 '밤 풍경' 지시에 원래의 'morning sunlight' 가 남아 낮 그대로 나옴. 3b 에게 합치게 하면 없는 '야자수'를 넣고 '가로등'을 빼서 규칙으로.
 */
const CONFLICT_GROUPS = [
  /\b(morning|sunrise|dawn|day ?time|day ?light|noon|midday|afternoon|sunlight|sunshine|sunlit|evening|sunset|dusk|twilight|golden hour|night|night ?time|midnight|moon ?light|starry)\b/i,
  /\b(spring|summer|autumn|fall foliage|winter|snow|snowy|snowing)\b/i,
  /\b(sunny|clear sky|blue sky|cloudy|overcast|rain|rainy|raining|fog|foggy|mist|misty|storm|stormy)\b/i,
];
export function mergeEditPrompt(change: string | null | undefined, base: string | null | undefined): string {
  const c = (change ?? '').trim();
  let parts = (base ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  for (const g of CONFLICT_GROUPS) if (g.test(c)) parts = parts.filter((x) => !g.test(x));
  return [c, ...parts].filter(Boolean).join(', ');
}

/**
 * 그리기 전 메모리 비우기 — Ollama 모델을 내리라고 한 뒤 실제로 비워질 때까지 기다림(최대 20초).
 * 12-28 실측: 번역(7b, keep_alive 0) 직후 바로 그리면 아직 메모리에 남아 있어 여유 0GB → Vulkan 메모리 부족.
 */
async function freeForDrawing(): Promise<string[]> {
  const freed = await unloadOthers('');
  for (let i = 0; i < 20; i++) {
    if (!(await loadedModels()).length) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  await new Promise((r) => setTimeout(r, 1500));   // 운영체제가 메모리를 돌려받을 틈
  return freed;
}

/** 완료 알림 내용(12-28) — 종류·설명 앞부분·결과(장수·크기 또는 실패 이유)·걸린 시간·만든 사람·화면 주소. 그림은 안 보냄 */
export function imageNotice(j: ImageJob) {
  const kind = j.upscale ? `${j.upscale.scale}배 키우기` : j.edit?.kind === 'erase' ? '칠한 곳 지우기'
    : j.edit ? (j.edit.kind === 'mask' ? '칠한 곳만 다시 그리기' : '전체 다시 그리기') : j.quality === 'final' ? '고품질' : '빠른 시안';
  const subject = j.upscale ? `${j.ref?.w ?? '?'}×${j.ref?.h ?? '?'} → ${j.width}×${j.height}`
    : clip(j.edit?.kind === 'erase' ? `칠한 곳 ${j.maskPct ?? 0}%` : j.prompt || j.promptEn || '참고 이미지·프리셋으로 그림', 80);
  const ok = j.state === 'done' && j.images.length > 0;
  const result = ok ? `성공 · ${j.images.length}장 ${j.width}×${j.height}${j.retried ? ' (메모리 부족으로 다시 시도)' : ''}` : `실패 · ${clip(j.error ?? '알 수 없음', 60)}`;
  return { kind: 'image' as const, title: `디자인 · ${kind}`, subject, ok, result, seconds: j.sec ?? 0, by: j.by, link: '/design' };
}

/** 코드 어시스턴트가 모델을 쓰는 중인지(lib/assist.ts 가 등록 — 서로 import 하지 않게 globalThis 로) */
export const assistBusy = () => !!(globalThis as unknown as { __vizAssistBusy?: () => boolean }).__vizAssistBusy?.();

class ImageJobs {
  private queue: string[] = [];
  running: string | null = null;
  private proc: ChildProcess | null = null;
  private canceled = new Set<string>();

  constructor() {
    // runs.ts 가 다음 실행을 시작하기 전에 확인 (순환 import 를 피해 전역으로)
    (globalThis as unknown as { __vizImageBusy?: () => boolean }).__vizImageBusy = () => this.running !== null;
  }

  get(id: string): ImageJob | null {
    if (!IMAGE_ID_RE.test(id)) return null;
    try { return JSON.parse(fs.readFileSync(path.join(jobDir(id), 'job.json'), 'utf8')); } catch { return null; }
  }
  private save(j: ImageJob) { fs.writeFileSync(path.join(jobDir(j.id), 'job.json'), JSON.stringify(j, null, 2), 'utf8'); }

  /** 이 관리자가 만든 최근 작업(남의 작업이 많아도 내 것이 밀려나지 않게 거른 뒤 자름) */
  list(by: string, limit = 60): ImageJob[] {
    let ids: string[] = [];
    try { ids = fs.readdirSync(IMAGES_DIR).filter((d) => IMAGE_ID_RE.test(d)).sort().reverse(); } catch { return []; }
    const out: ImageJob[] = [];
    for (const id of ids) {
      const j = this.get(id);
      if (j && j.by === by) out.push(j);
      if (out.length >= limit) break;
    }
    // 같은 초에 만든 작업은 id 뒤 4글자(무작위) 순서라 만든 시각으로 다시 정렬 — 올린 사진과 바로 이은 수정이 뒤바뀌던 것
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** 만든 사람만 — 아니면 null (남의 작업은 없는 것처럼) */
  getOwn(id: string, by: string): ImageJob | null {
    const j = this.get(id);
    return j && j.by === by ? j : null;
  }

  /** 다른 관리자의 대기·진행 중 이미지 작업 수(내 화면의 '기다리는 중' 안내용 — 내용은 안 보임) */
  othersActive(by: string): number {
    return [this.running, ...this.queue].filter((id): id is string => !!id).map((id) => this.get(id)).filter((j) => j && j.by !== by).length;
  }

  /** 참고 이미지 읽기 — 올린 그림(data URL·base64) 또는 갤러리 그림('<작업 id>/img-N.png'). PNG·JPEG 만(엔진이 읽는 형식) */
  private readRef(input: { by: string; refData?: string | null; refFrom?: string | null }): { buf: Buffer; ext: 'png' | 'jpg'; w: number; h: number; from: string | null; aspect: number } | string | null {
    let buf: Buffer | null = null; let from: string | null = null; let aspect: number | null = null;
    if (input.refFrom) {
      const m = input.refFrom.match(/^(img-\d{8}-\d{6}-[a-z0-9]{4})\/((?:img-\d{1,2}|ref)\.(?:png|jpg))$/);
      const p = m && this.getOwn(m[1], input.by) ? this.imagePath(m[1], m[2]) : null;
      if (!p) return '참고할 그림을 찾을 수 없습니다(지워졌을 수 있음).';
      buf = fs.readFileSync(p); from = input.refFrom;
      // 시안은 64px 단위라 16:9 참고 이미지가 512×320(16:10)이 됨 → 그 시안을 다시 참고할 때는 원래 참고 이미지 비율을 이어받음
      const src = this.get(m![1]);
      if (src?.size === 'ref' && src.ref) aspect = src.ref.w / src.ref.h;
    } else if (input.refData) {
      const b64 = input.refData.replace(/^data:image\/[a-z+.-]+;base64,/i, '');
      if (b64.length > REF_MAX_BYTES * 1.4) return '참고 이미지가 너무 큽니다(8MB 까지).';
      buf = Buffer.from(b64, 'base64');
    } else return null;
    if (buf.length > REF_MAX_BYTES) return '참고 이미지가 너무 큽니다(8MB 까지).';
    const k = sniff(buf);
    if (k !== 'png' && k !== 'jpg') return '참고 이미지는 PNG·JPEG 만 됩니다.';
    const sz = imageSize(buf);
    if (!sz || sz.width < 64 || sz.height < 64 || sz.width > 8192 || sz.height > 8192) return '참고 이미지 크기를 읽지 못했습니다(64~8192px).';
    return { buf, ext: k, w: sz.width, h: sz.height, from, aspect: aspect ?? sz.width / sz.height };
  }

  create(input: { by: string; prompt: string; promptEn?: string | null; quality: 'draft' | 'final'; size: ImageSize; seed?: number | null; count?: number; fromJob?: string | null; fromIndex?: number | null;
    refData?: string | null; refFrom?: string | null; refName?: string | null; strength?: number | null; preset?: string | null }): ImageJob | string {
    const prompt = input.prompt.trim();
    const ref = this.readRef(input);
    if (typeof ref === 'string') return ref;
    const preset = presetById(input.preset);
    // 참고 이미지나 프리셋이 있으면 설명 없이도 그림(참고 그림을 프리셋 화풍으로 바꾸기 등)
    if (!prompt && !input.promptEn?.trim() && !ref && !preset) return '무엇을 그릴지 설명을 입력하세요.';
    if (BLOCK.test(prompt) || BLOCK.test(input.promptEn ?? '')) return '이 요청은 그릴 수 없습니다(성인물·딥페이크 등).';
    if (!enginePath()) return '이미지 생성 엔진이 없습니다. 위의 "엔진 받기"를 먼저 하세요.';
    const model: ImageModelId = input.quality === 'final' ? 'zimage' : 'sdturbo';
    if (!modelReady(model)) return `${model === 'zimage' ? 'Z-Image Turbo' : 'SD-Turbo'} 모델이 없습니다. 위에서 먼저 받으세요.`;
    const sizeKey: ImageSize = input.size === 'ref' ? (ref ? 'ref' : 'square') : (input.size in IMAGE_SIZES ? input.size : 'square');
    // 참고 이미지 비율: 긴 변 1024(고품질)로 놓고 아래에서 시안이면 512 로 줄임
    const s = sizeKey === 'ref' && ref
      ? (ref.aspect >= 1 ? { w: 1024, h: Math.min(1024, Math.max(256, 1024 / ref.aspect)) } : { w: Math.min(1024, Math.max(256, 1024 * ref.aspect)), h: 1024 })
      : IMAGE_SIZES[sizeKey as keyof typeof IMAGE_SIZES];
    // 시안은 긴 변을 512 로 — SD-Turbo 는 512px 에서 학습됐고 시간도 짧게. 단위: SD-Turbo 64px(U-Net), Z-Image 16px(1024×576 = 16:9 그대로)
    const scale = input.quality === 'draft' ? 512 / Math.max(s.w, s.h) : 1;
    const unit = model === 'zimage' ? 16 : 64;
    const r64 = (v: number) => Math.max(256, Math.round((v * scale) / unit) * unit);
    const id = newId();
    fs.mkdirSync(jobDir(id), { recursive: true });
    let refInfo: ImageJob['ref'] = null;
    if (ref) {
      const file = `ref.${ref.ext}`;
      fs.writeFileSync(path.join(jobDir(id), file), ref.buf);
      refInfo = { file, w: ref.w, h: ref.h, from: ref.from, name: ref.from ? null : (input.refName ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').slice(0, 80) || null };
    }
    const strength = ref ? Math.max(0.2, Math.min(0.9, typeof input.strength === 'number' && Number.isFinite(input.strength) ? input.strength : REF_STRENGTHS.normal)) : null;
    const job: ImageJob = {
      id, by: input.by, createdAt: new Date().toISOString(), state: 'queued',
      prompt, promptEn: input.promptEn?.trim() || null, promptAuto: false,
      quality: input.quality, model, size: sizeKey, width: r64(s.w), height: r64(s.h),
      seed: Number.isInteger(input.seed) && (input.seed as number) >= 0 ? (input.seed as number) : Math.floor(Math.random() * 2_000_000_000),
      count: Math.max(1, Math.min(input.quality === 'final' ? 2 : 4, input.count ?? (input.quality === 'final' ? 1 : 4))),
      fromJob: input.fromJob ?? null, fromIndex: input.fromIndex ?? null, images: [],
      ref: refInfo, strength, preset: preset?.id ?? null, style: preset?.image ?? null,
    };
    this.save(job);
    this.queue.push(id);
    this.pump();
    return job;
  }

  /** 업스케일 — parent('<작업 id>/img-N.png')를 2배·4배로 */
  upscaleJob(input: { by: string; parent: string; scale: number }): ImageJob | string {
    const m = input.parent.match(/^(img-\d{8}-\d{6}-[a-z0-9]{4})\/(img-\d{1,2}\.png)$/);
    const src = m ? this.getOwn(m[1], input.by) : null;
    const srcPath = m ? this.imagePath(m[1], m[2]) : null;
    if (!src || !srcPath) return '키울 그림을 찾을 수 없습니다(지워졌을 수 있음).';
    if (!enginePath()) return '이미지 생성 엔진이 없습니다. 위의 "엔진 받기"를 먼저 하세요.';
    if (!modelReady('upscale')) return "업스케일 모델(Real-ESRGAN x4plus)이 없습니다. 위의 '준비'에서 먼저 받으세요.";
    const scale: 2 | 4 = input.scale === 2 ? 2 : 4;
    const buf = fs.readFileSync(srcPath);
    const sz = imageSize(buf);
    if (!sz) return '그림 크기를 읽지 못했습니다.';
    if (Math.max(sz.width, sz.height) > 1024) return '긴 변 1024px 까지만 키울 수 있습니다(이미 키운 그림은 다시 키우지 않음).';
    const id = newId();
    fs.mkdirSync(jobDir(id), { recursive: true });
    fs.writeFileSync(path.join(jobDir(id), 'ref.png'), buf);
    const job: ImageJob = {
      id, by: input.by, createdAt: new Date().toISOString(), state: 'queued',
      prompt: '', promptEn: null, promptAuto: false,
      quality: src.quality, model: 'upscale', size: src.size, width: sz.width * scale, height: sz.height * scale,
      seed: 0, count: 1, images: [], ref: { file: 'ref.png', w: sz.width, h: sz.height, from: input.parent, name: null },
      preset: src.preset ?? null, parent: input.parent, upscale: { scale },
    };
    this.save(job);
    this.queue.push(id);
    this.pump();
    return job;
  }

  /** 업스케일 실행 — 4배로 키우고(메모리 부족이면 조각을 64px 로 줄여 한 번 더), 2배면 절반으로 줄여 img-1.png */
  private async runUpscale(job: ImageJob) {
    const dir = jobDir(job.id);
    job.stage = 'memory'; this.save(job);
    job.freed = await freeForDrawing();
    const exe = enginePath()!;
    job.stage = 'draw'; job.current = 1; job.step = 0; job.steps = 0; this.save(job);
    const tI = Date.now();
    const raw = path.join(dir, job.upscale!.scale === 4 ? 'img-1.png' : 'up-x4.png');
    const logPath = path.join(dir, 'sd-1.log');
    let code = await this.spawnSd(exe.path, upscaleArgs(path.join(dir, 'ref.png'), raw), logPath, job, false);
    if (code !== 0 && !this.canceled.has(job.id) && /ErrorOutOfDeviceMemory|failed to allocate/i.test(fs.readFileSync(logPath, 'utf8'))) {
      job.stage = 'memory'; job.retried = (job.retried ?? 0) + 1; this.save(job);
      await freeForDrawing(); await new Promise((r) => setTimeout(r, 6000));
      job.stage = 'draw'; this.save(job);
      code = await this.spawnSd(exe.path, upscaleArgs(path.join(dir, 'ref.png'), raw, 64), logPath, job, true);
    }
    if (this.canceled.has(job.id)) return;
    let bytes = 0;
    try { bytes = fs.statSync(raw).size; } catch { bytes = 0; }
    if (code !== 0 || bytes < 5_000) throw new Error(`키우기 실패 (종료 ${code}, ${bytes}바이트) — sd-1.log 를 확인하세요.`);
    const out = path.join(dir, 'img-1.png');
    if (job.upscale!.scale === 2) {
      job.stage = 'finish'; this.save(job);
      fs.writeFileSync(out, encodePng(resizeBilinear(decodePng(fs.readFileSync(raw)), job.width, job.height)));
      fs.rmSync(raw, { force: true });
      bytes = fs.statSync(out).size;
    }
    job.images.push({ file: 'img-1.png', seed: 0, sec: Math.round((Date.now() - tI) / 1000), bytes });
    this.save(job);
  }

  /** 올린 사진을 갤러리 작업으로 — data = PNG data URL(브라우저가 긴 변 1024 이하 PNG 로 바꿔 보냄) */
  upload(input: { by: string; data: string; name?: string | null; ow?: number | null; oh?: number | null }): ImageJob | string {
    const b64 = input.data.replace(/^data:image\/png;base64,/i, '');
    if (!b64 || b64.length > REF_MAX_BYTES * 1.4) return '사진이 없거나 너무 큽니다(8MB 까지).';
    const buf = Buffer.from(b64, 'base64');
    if (sniff(buf) !== 'png') return '사진을 읽지 못했습니다(PNG 로 바꿔 보내야 합니다).';
    let r: Raster;
    try { r = decodePng(buf); } catch { return '사진을 읽지 못했습니다.'; }
    // 원래 크기(브라우저가 줄이기 전 — 표시용, 이상한 값이면 받은 크기)
    const okDim = (v: number | null | undefined) => (typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 100_000 ? v : null);
    const w0 = okDim(input.ow) ?? r.width, h0 = okDim(input.oh) ?? r.height;
    const long = Math.max(r.width, r.height);
    if (long > 1024) { const s = 1024 / long; r = resizeBilinear(r, Math.round(r.width * s), Math.round(r.height * s)); }
    const cw = Math.floor(r.width / 64) * 64, ch = Math.floor(r.height / 64) * 64;
    if (cw < 256 || ch < 256) return '사진이 너무 작습니다 — 가로·세로 모두 256px 이상이어야 합니다.';
    r = cropRaster(r, Math.floor((r.width - cw) / 2), Math.floor((r.height - ch) / 2), cw, ch);
    const out = encodePng(r);
    const quality: 'draft' | 'final' = Math.max(cw, ch) >= 640 ? 'final' : 'draft';
    const id = newId();
    fs.mkdirSync(jobDir(id), { recursive: true });
    fs.writeFileSync(path.join(jobDir(id), 'img-1.png'), out);
    const now = new Date().toISOString();
    const name = (input.name ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').slice(0, 80) || null;
    const job: ImageJob = {
      id, by: input.by, createdAt: now, startedAt: now, endedAt: now, state: 'done',
      prompt: name ?? '', promptEn: null, promptAuto: false,
      quality, model: quality === 'final' ? 'zimage' : 'sdturbo', size: 'ref', width: cw, height: ch,
      seed: Math.floor(Math.random() * 2_000_000_000), count: 1,
      images: [{ file: 'img-1.png', seed: 0, sec: 0, bytes: out.length }], sec: 0,
      uploaded: { name, w0, h0 },
    };
    this.save(job);
    return job;
  }

  /**
   * 3단계: 이어서 수정 — parent('<작업 id>/img-N.png')를 같은 모델·크기·화풍으로 다시 그림.
   * kind whole = 전체(strength 조금·보통·많이), mask = 칠한 곳만(maskData = 원본과 같은 크기의 PNG, 칠한 곳이 불투명·밝음)
   */
  edit(input: { by: string; parent: string; kind: 'whole' | 'mask' | 'erase'; instruction: string; photoDesc?: string | null; strength?: number | null; maskData?: string | null; count?: number }): ImageJob | string {
    const m = input.parent.match(/^(img-\d{8}-\d{6}-[a-z0-9]{4})\/(img-\d{1,2}\.png)$/);
    const src = m ? this.getOwn(m[1], input.by) : null;
    const srcPath = m ? this.imagePath(m[1], m[2]) : null;
    if (!src || !srcPath) return '수정할 그림을 찾을 수 없습니다(지워졌을 수 있음).';
    const erase = input.kind === 'erase';
    const instruction = erase ? '칠한 곳 지우기' : input.instruction.trim().slice(0, 500);
    if (!instruction) return '어떻게 바꿀지 적어 주세요.';
    if (BLOCK.test(instruction)) return '이 요청은 그릴 수 없습니다(성인물·딥페이크 등).';
    if (!enginePath()) return '이미지 생성 엔진이 없습니다. 위의 "엔진 받기"를 먼저 하세요.';
    // 지운 그림(model inpaint)을 다시 고칠 때는 품질에 맞는 그리기 모델로
    const model: ImageModelId = erase ? 'inpaint' : src.quality === 'final' ? 'zimage' : 'sdturbo';
    if (!modelReady(model)) return `${model === 'zimage' ? 'Z-Image Turbo' : model === 'inpaint' ? 'SD 1.5 Inpainting(칠한 곳 지우기용)' : 'SD-Turbo'} 모델이 없습니다. 위의 '준비'에서 먼저 받으세요.`;
    const buf = fs.readFileSync(srcPath);
    const sz = imageSize(buf);
    if (!sz) return '수정할 그림의 크기를 읽지 못했습니다.';
    if (Math.max(sz.width, sz.height) > 1024) return '키운 그림(긴 변 1024px 초과)은 수정할 수 없습니다 — 키우기 전 그림에서 수정한 뒤 다시 키우세요.';
    let mask: Buffer | null = null; let maskPct = 0;
    if (input.kind === 'mask' || erase) {
      const b64 = (input.maskData ?? '').replace(/^data:image\/png;base64,/i, '');
      if (!b64 || b64.length > REF_MAX_BYTES * 1.4) return '칠한 곳(마스크)이 없거나 너무 큽니다.';
      let r: Raster;
      try { r = decodePng(Buffer.from(b64, 'base64')); } catch { return '칠한 곳(마스크)을 읽지 못했습니다.'; }
      if (r.width !== sz.width || r.height !== sz.height) return `칠한 곳의 크기(${r.width}×${r.height})가 그림(${sz.width}×${sz.height})과 다릅니다.`;
      const a = maskAlpha(r);
      maskPct = Math.round((a.reduce((x, y) => x + (y > 0.5 ? 1 : 0), 0) / a.length) * 1000) / 10;
      if (maskPct < 0.2) return '칠한 곳이 없습니다 — 바꿀 곳을 붓으로 칠하세요.';
      if (maskPct > 92) return '거의 전체를 칠했습니다 — "전체 다시 그리기"를 쓰세요.';
      mask = encodePng({ width: r.width, height: r.height, data: (() => { const d = new Uint8Array(a.length * 4); for (let i = 0; i < a.length; i++) { const v = a[i] > 0.5 ? 255 : 0; d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255; } return d; })() }, true);
    }
    const num = typeof input.strength === 'number' && Number.isFinite(input.strength) ? input.strength : null;
    const strength = erase ? 1 : input.kind === 'mask' ? Math.max(0.5, Math.min(1, num ?? MASK_STRENGTHS.new))
      : Math.max(0.2, Math.min(0.85, num ?? EDIT_STRENGTHS.normal));
    const id = newId();
    fs.mkdirSync(jobDir(id), { recursive: true });
    fs.writeFileSync(path.join(jobDir(id), 'ref.png'), buf);
    if (mask) fs.writeFileSync(path.join(jobDir(id), 'mask.png'), mask);
    const seedIdx = src.images.find((x) => x.file === m![2])?.seed ?? src.seed;
    // 올린 사진: 설명이 없으면 지시만으로 그려 구도가 사라짐(12-28 실측 — '눈 내리는 겨울'이 전혀 다른 숲 그림으로) → 적은 설명을 원래 설명으로, 사진 작업에도 기억
    let photoDesc: string | null = null;
    if (src.uploaded && !src.edit) {
      photoDesc = (input.photoDesc ?? '').trim().slice(0, 300) || src.uploaded.desc || null;
      if (photoDesc && BLOCK.test(photoDesc)) return '이 요청은 그릴 수 없습니다(성인물·딥페이크 등).';
      if (photoDesc && photoDesc !== src.uploaded.desc) { src.uploaded.desc = photoDesc; this.save(src); }
    }
    const job: ImageJob = {
      id, by: input.by, createdAt: new Date().toISOString(), state: 'queued',
      prompt: instruction, promptEn: erase ? ERASE_PROMPT : /[가-힣]/.test(instruction) ? null : instruction, promptAuto: false,
      quality: src.quality, model, size: src.size, width: sz.width, height: sz.height,
      seed: seedIdx + 1,
      // 시안 부분 수정은 4장(12-28 실측: 새 물건이 생길지는 seed 마다 다름 — 같은 조건에서 한 번은 장미가 생기고 한 번은 안 생김)
      count: erase ? 1 : Math.max(1, Math.min(src.quality === 'final' ? 1 : 4, input.count ?? (src.quality === 'final' ? 1 : input.kind === 'mask' ? 4 : 2))),
      images: [], ref: { file: 'ref.png', w: sz.width, h: sz.height, from: input.parent, name: null }, strength,
      preset: src.preset ?? null, style: erase ? null : src.style ?? null,
      parent: input.parent, edit: { kind: input.kind, instruction },
      // 수정한 그림을 또 고칠 때는 그 그림을 그린 프롬프트(바뀐 모습 + 원래 설명)가 새 '원래 설명'
      base: src.edit ? src.scene ?? (mergeEditPrompt(src.promptEn, src.base) || null) : src.promptEn ?? null,
      mask: mask ? 'mask.png' : null, maskPct: mask ? maskPct : null,
      photoDesc,
    };
    this.save(job);
    this.queue.push(id);
    this.pump();
    return job;
  }

  /**
   * 칠한 곳 지우기 준비 — 칠한 곳을 긴 변의 1.2% 만큼 넓히고(가장자리 잔상 없게), 둘레를 넉넉히(칠한 크기의 35%, 최소 32px) 더해 잘라
   * 긴 변 512·64px 단위로 맞춤. 엔진 입력은 넓힌 곳을 중간 회색으로 지운 그림 + 같은 크기 마스크. 붙일 때 가중은 넓힌 곳 안쪽으로 서서히.
   */
  private eraseFiles(dir: string, src: string, w: number, h: number) {
    const o = decodePng(fs.readFileSync(src));
    const a = maskAlpha(decodePng(fs.readFileSync(path.join(dir, 'mask.png'))));
    const r = Math.max(3, Math.round(Math.max(w, h) * 0.012));
    const grow = blurAlpha(a, w, h, r);
    const dil = new Float32Array(a.length);
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let i = 0; i < a.length; i++) {
      if (a[i] > 0.5 || grow[i] > 0.02) {
        dil[i] = 1;
        const x = i % w, y = (i - x) / w;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
    // 둘레(맥락) 더하기 — 칠한 크기의 35%(최소 32px), 512 보다 작으면 512 까지 넓힘(그림 안에서)
    const pad = Math.max(32, Math.round(0.35 * Math.max(x1 - x0 + 1, y1 - y0 + 1)));
    let bx = Math.max(0, x0 - pad), by = Math.max(0, y0 - pad);
    let bw = Math.min(w, x1 + pad + 1) - bx, bh = Math.min(h, y1 + pad + 1) - by;
    const growTo = (pos: number, len: number, want: number, max: number) => {
      if (len >= want) return [pos, len];
      const nl = Math.min(max, want); let np = pos - Math.floor((nl - len) / 2);
      np = Math.max(0, Math.min(max - nl, np));
      return [np, nl];
    };
    [bx, bw] = growTo(bx, bw, 512, w); [by, bh] = growTo(by, bh, 512, h);
    const sc = 512 / Math.max(bw, bh);
    const tw = Math.max(256, Math.round((bw * sc) / 64) * 64), th = Math.max(256, Math.round((bh * sc) / 64) * 64);
    // 엔진 입력: 넓힌 곳을 정확한 중간 회색으로
    const crop = cropRaster(o, bx, by, bw, bh);
    const mk = new Uint8Array(bw * bh * 4);
    for (let j = 0; j < bh; j++) for (let i = 0; i < bw; i++) {
      const s = (j * bw + i) * 4; const on = dil[(by + j) * w + bx + i] > 0.5;
      if (on) { crop.data[s] = crop.data[s + 1] = crop.data[s + 2] = 128; }
      const v = on ? 255 : 0; mk[s] = mk[s + 1] = mk[s + 2] = v; mk[s + 3] = 255;
    }
    const inFile = path.join(dir, 'erase-in.png'); const maskFile = path.join(dir, 'erase-mask.png');
    fs.writeFileSync(inFile, encodePng(resizeBilinear(crop, tw, th)));
    const mr = resizeBilinear({ width: bw, height: bh, data: mk }, tw, th);
    for (let i = 0; i < mr.data.length; i += 4) { const v = mr.data[i] > 0 ? 255 : 0; mr.data[i] = mr.data[i + 1] = mr.data[i + 2] = v; }
    fs.writeFileSync(maskFile, encodePng(mr, true));
    // 붙일 가중: 넓힌 곳 안쪽으로 r 만큼 서서히(바깥은 원본 그대로)
    const b2 = blurAlpha(dil, w, h, r);
    const soft = new Float32Array(a.length);
    for (let i = 0; i < a.length; i++) { let k = dil[i] > 0.5 ? Math.min(1, Math.max(0, (b2[i] - 0.5) * 2)) : 0; k = k * k * (3 - 2 * k); soft[i] = Math.max(k, a[i] > 0.5 ? 1 : 0); }
    return { inFile, maskFile, tw, th, box: { x: bx, y: by, w: bw, h: bh }, soft };
  }
  /** 지운 결과(엔진 크기)를 잘라 낸 크기로 되돌려 원본에 붙임 */
  private erasePaste(src: string, raw: string, out: string, e: { box: { x: number; y: number; w: number; h: number }; soft: Float32Array }) {
    const o = decodePng(fs.readFileSync(src));
    const g = resizeBilinear(decodePng(fs.readFileSync(raw)), e.box.w, e.box.h);
    for (let j = 0; j < e.box.h; j++) for (let i = 0; i < e.box.w; i++) {
      const p = (e.box.y + j) * o.width + e.box.x + i; const k = e.soft[p];
      if (k <= 0) continue;
      const d = p * 4, s = (j * e.box.w + i) * 4;
      for (let c = 0; c < 3; c++) o.data[d + c] = Math.round(o.data[d + c] * (1 - k) + g.data[s + c] * k);
    }
    fs.writeFileSync(out, encodePng(o));
  }

  /** 부분 수정 합성 가중(칠한 곳 안쪽으로 서서히 1, 바깥은 0)과 엔진에 줄 마스크(칠한 곳 그대로)를 만듦 */
  private maskFiles(dir: string, w: number, h: number): { soft: Float32Array; sdMask: string } {
    const a = maskAlpha(decodePng(fs.readFileSync(path.join(dir, 'mask.png'))));
    const r = Math.max(2, Math.round(Math.max(w, h) * 0.03));
    const b = blurAlpha(a, w, h, r);
    const soft = new Float32Array(a.length);
    const d = new Uint8Array(w * h * 4);
    for (let i = 0; i < a.length; i++) {
      const on = a[i] > 0.5;
      // 가장자리(흐린 값 0.5)에서 0 → 안쪽 깊이 r 쯤에서 1, smoothstep
      let k = on ? Math.min(1, Math.max(0, (b[i] - 0.5) * 2)) : 0;
      k = k * k * (3 - 2 * k);
      soft[i] = k;
      const v = on ? 255 : 0; d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255;
    }
    const sdMask = path.join(dir, 'mask-sd.png');
    fs.writeFileSync(sdMask, encodePng({ width: w, height: h, data: d }, true));
    return { soft, sdMask };
  }
  private composite(orig: string, gen: string, mk: { soft: Float32Array }) {
    const o = decodePng(fs.readFileSync(orig)); const g = decodePng(fs.readFileSync(gen));
    if (o.width !== g.width || o.height !== g.height) return;   // 크기가 다르면(엔진이 바꿈) 그대로 둠
    fs.copyFileSync(gen, gen.replace(/\.png$/, '.raw.png'));   // 엔진 결과 원본(진단용, 화면에는 안 보임)
    const soft = mk.soft;
    const out = new Uint8Array(o.data.length);
    for (let i = 0; i < soft.length; i++) {
      const k = soft[i]; const d = i * 4;
      for (let c = 0; c < 3; c++) out[d + c] = Math.round(o.data[d + c] * (1 - k) + g.data[d + c] * k);
      out[d + 3] = 255;
    }
    fs.writeFileSync(gen, encodePng({ width: o.width, height: o.height, data: out }));
  }

  cancel(id: string): boolean {
    const j = this.get(id);
    if (!j || (j.state !== 'queued' && j.state !== 'running')) return false;
    this.canceled.add(id);
    if (j.state === 'queued') {
      this.queue = this.queue.filter((x) => x !== id);
      j.state = 'canceled'; j.endedAt = new Date().toISOString(); this.save(j);
    } else if (this.running === id) {
      try { this.proc?.kill(); } catch { /* 끝남 */ }
    }
    return true;
  }

  remove(id: string): 'ok' | 'active' | 'missing' {
    const j = this.get(id);
    if (!j) return 'missing';
    if (j.state === 'queued' || j.state === 'running') return 'active';
    fs.rmSync(jobDir(id), { recursive: true, force: true });
    return 'ok';
  }

  /** 영어 프롬프트 — 못 바꾸면 Z-Image 는 원문으로(글 인코더가 Qwen3 라 한국어를 이해), 나머지 모델은 엉뚱한 그림 대신 실패로 알림 */
  // Z-Image 도 번역을 먼저 함 — 한국어 그대로는 간단한 것만 통함(2027-01-01 비교, 같은 seed: '비 오는 밤 골목의 포장마차, 수채화'가 낮의 승합차로, '비빔밥'이 검은 밥으로. 번역하면 둘 다 맞음)
  private async english(job: ImageJob, text: string, edit = false): Promise<{ text: string; auto: boolean }> {
    const en = await toEnglish(text, edit);
    if (en) { if (en.model) job.translator = en.model; return en; }
    if (job.model === 'zimage') return { text, auto: false };
    throw new Error(NO_ENGLISH);
  }

  /** sd-cli 한 번 실행 — 진행 단계는 job 에 기록, 로그는 파일에(again 이면 이어 씀) */
  private spawnSd(exe: string, args: string[], logPath: string, job: ImageJob, again: boolean, batch = false): Promise<number | null> {
    const log = fs.createWriteStream(logPath, { flags: again ? 'a' : 'w' });
    if (again) log.write('\n=== 메모리 부족으로 다시 시도 ===\n');
    return new Promise<number | null>((ok) => {
      const p = this.proc = spawn(exe, args, { cwd: path.dirname(exe), windowsHide: true });
      let started = 0;
      const onData = (b: Buffer) => {
        log.write(b);
        const text = b.toString();
        // 여러 장을 한 번에 그릴 때(-b) 몇 번째 그림인지 — 그림마다 한 번 찍힘
        const n = text.match(/sampling started/g)?.length ?? 0;
        if (n && batch) { started += n; job.current = Math.min(started, job.count); job.step = 0; this.save(job); }
        const m = [...text.matchAll(/(\d+)\/(\d+) -\s+[\d.]+(?:s\/it|it\/s)/g)].pop();   // 빠르면 it/s 로 찍힘(Mac)
        if (m) { job.step = Number(m[1]); job.steps = Number(m[2]); this.save(job); }
      };
      p.stdout?.on('data', onData); p.stderr?.on('data', onData);
      const done = (c: number | null) => { this.proc = null; log.end(() => ok(c)); };
      p.on('error', () => done(-1));
      p.on('close', (c) => done(c));
    });
  }

  /** 코딩 실행이 돌고 있으면 기다렸다가 다시 시도 */
  private pump() {
    if (this.running || !this.queue.length) return;
    const runsBusy = (globalThis as unknown as { __vizRunsBusy?: () => boolean }).__vizRunsBusy?.();
    if (runsBusy) { setTimeout(() => this.pump(), 5000); return; }
    // 코드 어시스턴트가 답하는 중(기다리는 질문 포함)·고치는 중이면 기다림 — 같이 돌면 서로 모델을 내리고 메모리를 다퉈 둘 다 느려짐(2027-01-01 실측: 질문 15초 → 52초, 그림 21초 → 58초)
    if (assistBusy()) { setTimeout(() => this.pump(), 1000); return; }
    const id = this.queue.shift()!;
    void this.run(id);
  }

  private async run(id: string) {
    const job = this.get(id);
    if (!job) return this.pump();
    this.running = id;
    const awake = keepAwake();
    const t0 = Date.now();
    job.state = 'running'; job.startedAt = new Date().toISOString();
    try {
      if (job.upscale) {
        await this.runUpscale(job);
      } else {
      if (!job.promptEn && job.prompt) {
        job.stage = 'prompt'; this.save(job);
        const en = await this.english(job, job.prompt, !!job.edit);
        job.promptEn = en.text; job.promptAuto = en.auto;
      }
      // 올린 사진의 설명 → 영어 '원래 설명'
      if (job.photoDesc && !job.base) {
        job.stage = 'prompt'; this.save(job);
        job.base = (await this.english(job, job.photoDesc)).text;
      }
      // 한국어 그대로 그린 그림(Z-Image)을 수정할 때 — 원래 설명도 영어로 바꿔야 지시와 부딪히는 말(아침 ↔ 밤)을 뺄 수 있음
      if (job.edit && job.edit.kind !== 'erase' && /[가-힣]/.test(job.base ?? '')) {
        job.stage = 'prompt'; this.save(job);
        job.base = (await this.english(job, job.base!)).text;
      }
      // 설명 없이 참고 이미지·프리셋만 — 참고 그림을 그대로 다듬게. 이어서 수정(전체)은 '바뀔 모습, 원래 그림 설명' 순(앞쪽이 더 강하게 먹힘).
      // 부분 수정은 넣을 것만(12-28 실측: 원래 장면 설명까지 주면 SD-Turbo 가 칠한 곳에 장면을 그대로 그려 장미가 안 생김, 넣을 것만 주면 생김)
      if (job.edit) job.scene = job.edit.kind === 'erase' ? job.base ?? null : mergeEditPrompt(job.promptEn, job.base) || null;
      const er = job.edit?.kind === 'erase' && job.ref ? this.eraseFiles(jobDir(id), path.join(jobDir(id), job.ref.file), job.width, job.height) : null;
      const base = job.edit?.kind === 'mask' ? `${job.promptEn || job.prompt}, high quality, photo` : job.edit ? job.scene ?? '' : job.promptEn || 'high quality, detailed, same scene';
      const fullPrompt = job.style ? `${base}, ${job.style}` : base;
      const init = job.ref ? path.join(jobDir(id), job.ref.file) : null;
      const mk = job.mask && !er ? this.maskFiles(jobDir(id), job.width, job.height) : null;
      // 시간대·계절·날씨를 바꾸는 전체 수정은 '보통' 이하로는 안 바뀜 → 최소 0.7 (화면에 알림)
      if (job.edit?.kind === 'whole' && (job.strength ?? 0) < GLOBAL_CHANGE_MIN && CONFLICT_GROUPS.some((g) => g.test(job.promptEn ?? ''))) {
        job.strength = GLOBAL_CHANGE_MIN; job.strengthAuto = true;
      }
      job.stage = 'memory'; this.save(job);
      job.freed = await freeForDrawing();   // 코딩·번역 모델이 메모리에 남아 있으면 내리고 비워질 때까지 (생성에 4.5~6GB 필요)
      const exe = enginePath()!;
      // 여러 장이면 엔진을 한 번만 띄워 이어서 그림(-b) — 장마다 모델을 다시 읽지 않게(2027-01-01 실측 M2 Pro SD-Turbo: 1장 8.9초, 4장 묶음 14.5초. seed 가 같으면 그림도 같음).
      // 그림은 마지막에 한꺼번에 저장됨. 실패하면(메모리 부족·옵션을 모르는 옛 엔진) 아래에서 한 장씩 다시 그림
      if (job.count > 1 && !er && !jobDir(id).includes('%')) {
        const full = job.model === 'zimage' ? 8 : init ? 8 : 4;
        job.stage = 'draw'; job.current = 1; job.step = 0; job.steps = init && !mk ? Math.ceil(full * (job.strength ?? 0.6)) : full; this.save(job);
        const tB = Date.now();
        const args = [...sdArgs(job.model, { prompt: fullPrompt, width: job.width, height: job.height, seed: job.seed, out: path.join(jobDir(id), 'img-%d.png'), init, strength: job.strength ?? undefined, mask: mk?.sdMask ?? null, steps: full }),
          '-b', String(job.count), '--output-begin-idx', '1'];
        const logPath = path.join(jobDir(id), 'sd-batch.log');
        const code = await this.spawnSd(exe.path, args, logPath, job, false, true);
        const files = Array.from({ length: job.count }, (_, i) => `img-${i + 1}.png`);
        const size = (f: string) => { try { return fs.statSync(path.join(jobDir(id), f)).size; } catch { return 0; } };
        if (!this.canceled.has(id)) {
          if (code === 0 && files.every((f) => size(f) >= 5_000)) {
            const sec = Math.round((Date.now() - tB) / 1000 / job.count);
            for (const [i, file] of files.entries()) {
              if (mk && init) this.composite(init, path.join(jobDir(id), file), mk);
              job.images.push({ file, seed: job.seed + i, sec, bytes: size(file) });
            }
            this.save(job);
          } else {
            if (/ErrorOutOfDeviceMemory|failed to allocate/i.test(fs.readFileSync(logPath, 'utf8'))) job.retried = (job.retried ?? 0) + 1;
            job.stage = 'memory'; this.save(job);
            await freeForDrawing();
          }
        }
      }
      for (let i = job.images.length; i < job.count; i++) {
        if (this.canceled.has(id)) break;
        const file = `img-${i + 1}.png`;
        const seed = job.seed + i;
        // SD-Turbo 는 참고 이미지가 있으면 8단계(4단계면 strength 0.5·0.7 이 둘 다 3단계라 차이가 없고, 부분 수정도 작은 곳에 물건을 못 그림 — 12-28 실측)
        const full = er ? 20 : job.model === 'zimage' ? 8 : init ? 8 : 4;
        job.stage = 'draw'; job.current = i + 1; job.step = 0; job.steps = init && !mk ? Math.ceil(full * (job.strength ?? 0.6)) : full; this.save(job);
        const tI = Date.now();
        const args = er
          ? sdArgs('inpaint', { prompt: ERASE_PROMPT, width: er.tw, height: er.th, seed, out: path.join(jobDir(id), 'erase-raw.png'), init: er.inFile, strength: 1, mask: er.maskFile, steps: full })
          : sdArgs(job.model, { prompt: fullPrompt, width: job.width, height: job.height, seed, out: path.join(jobDir(id), file), init, strength: job.strength ?? undefined, mask: mk?.sdMask ?? null, steps: full });
        const logPath = path.join(jobDir(id), `sd-${i + 1}.log`);
        let code = await this.spawnSd(exe.path, args, logPath, job, false);
        // 메모리 부족(내장 그래픽은 시스템 메모리를 같이 씀 — 다른 프로그램이 많이 쓰면 실패, 12-28 실측)이면 한 번 더: 코딩 모델 다시 내리고 잠시 뒤, 그림 풀기를 나눠서
        if (code !== 0 && !this.canceled.has(id) && /ErrorOutOfDeviceMemory|failed to allocate/i.test(fs.readFileSync(logPath, 'utf8'))) {
          job.stage = 'memory'; job.retried = (job.retried ?? 0) + 1; this.save(job);
          await freeForDrawing();
          await new Promise((r) => setTimeout(r, 6000));
          job.stage = 'draw'; this.save(job);
          code = await this.spawnSd(exe.path, args.includes('--vae-tiling') ? args : [...args, '--vae-tiling'], logPath, job, true);
        }
        if (this.canceled.has(id)) break;
        if (er && code === 0 && init) { try { this.erasePaste(init, path.join(jobDir(id), 'erase-raw.png'), path.join(jobDir(id), file), er); } catch { /* 아래 크기 확인에서 실패 처리 */ } }
        let bytes = 0;
        try { bytes = fs.statSync(path.join(jobDir(id), file)).size; } catch { bytes = 0; }
        // 빠른 확인: 파일이 없거나 너무 작으면(빈·깨진 그림) 실패
        if (code !== 0 || bytes < 5_000) throw new Error(`그리기 실패 (종료 ${code}, ${bytes}바이트) — sd-${i + 1}.log 를 확인하세요.`);
        if (mk && init) { this.composite(init, path.join(jobDir(id), file), mk); bytes = fs.statSync(path.join(jobDir(id), file)).size; }
        job.images.push({ file, seed, sec: Math.round((Date.now() - tI) / 1000), bytes });
        this.save(job);
      }
      }
      job.state = this.canceled.has(id) ? 'canceled' : 'done';
    } catch (e) {
      job.state = this.canceled.has(id) ? 'canceled' : 'error';
      job.error = (e as Error).message;
    } finally {
      awake();
      this.canceled.delete(id);
      job.stage = undefined;
      job.endedAt = new Date().toISOString();
      job.sec = Math.round((Date.now() - t0) / 1000);
      this.save(job);
      if (job.state === 'done' || job.state === 'error') { try { notifyDone(imageNotice(job)); } catch { /* 알림 실패는 작업과 무관 */ } }
      this.running = null;
      (globalThis as unknown as { __vizRunsPump?: () => void }).__vizRunsPump?.();   // 기다리던 코딩 실행을 깨움
      this.pump();
    }
  }

  imagePath(id: string, file: string): string | null {
    if (!IMAGE_ID_RE.test(id) || !/^(?:img-\d{1,2}\.png|ref\.(?:png|jpg)|mask\.png)$/.test(file)) return null;
    const p = path.join(jobDir(id), file);
    return fs.existsSync(p) ? p : null;
  }
}

const g = globalThis as unknown as { __vizImages?: ImageJobs };
export const imageJobs: ImageJobs = (g.__vizImages ??= new ImageJobs());
if (Object.getPrototypeOf(imageJobs) !== ImageJobs.prototype) Object.setPrototypeOf(imageJobs, ImageJobs.prototype);
