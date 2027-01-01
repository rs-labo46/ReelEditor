//シーク操作が完了するか失敗するまで待ち、一定時間で打ち切る
export function waitForVideo(
  video: HTMLVideoElement,
  eventName: "loadeddata" | "seeked",
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const clear = () => {
      window.clearTimeout(timer);
      video.removeEventListener(eventName, ready);
      video.removeEventListener("error", failed);
      signal.removeEventListener("abort", aborted);
    };
    const ready = () => {
      clear();
      resolve();
    };
    const failed = () => {
      clear();
      reject(new Error("サムネイルを取得できません"));
    };
    const aborted = () => {
      clear();
      reject(new DOMException("中断", "AbortError"));
    };
    const timer = window.setTimeout(failed, 8000);
    video.addEventListener(eventName, ready, { once: true });
    video.addEventListener("error", failed, { once: true });
    signal.addEventListener("abort", aborted, { once: true });
    if (signal.aborted) aborted();
  });
}

// 必要な動画要素が揃い、操作可能な場合だけ再生処理を開始する。
// Reactの描画から独立した入口で、DOM破棄や操作禁止中にも再生を開始しない。
export async function withPreviewVideos(
  first: HTMLVideoElement | null,
  second: HTMLVideoElement | null,
  blocked: boolean,
  total: number,
  play: (first: HTMLVideoElement, second: HTMLVideoElement) => Promise<void>,
): Promise<void> {
  if (!first || !second || blocked || !total) return;
  await play(first, second);
}
