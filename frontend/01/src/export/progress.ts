// FFmpegの出力時刻（マイクロ秒）を、計画した出力時間に対する進捗に変換する。
// 変換が終わっても検査とアクセス確認が残るため、100%にはしない。
export function encodingProgress(timeUs: number, frameCount: number): number {
  if (
    !Number.isFinite(timeUs) ||
    !Number.isFinite(frameCount) ||
    frameCount <= 0
  )
    return 15;
  const durationUs = (frameCount * 1_000_000) / 30;
  const ratio = Math.max(0, Math.min(1, timeUs / durationUs));
  return Math.floor(15 + ratio * 75);
}
