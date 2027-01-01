import os from 'os';

/** 큰 모델(번역 9b·고치기와 웹 페이지 12b)을 쓸 만한 메모리인지 — Mac 은 16GB 에서 확인(M2 Pro). Windows·Linux 는 16GB 면 7b 로도 빠듯해서(12-28 실측) 24GB 부터.
 *  표시 용량이 조금 작게 잡히는 것을 감안해 0.5GB 여유. harness.py room_for_large 와 같은 기준 */
export const roomForAccurate = (total = os.totalmem(), platform: string = process.platform) => total >= ((platform === 'darwin' ? 16 : 24) - 0.5) * 1024 ** 3;
