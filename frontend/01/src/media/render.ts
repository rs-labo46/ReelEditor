import type { ExportPlan, ExportResult } from "../export/types";

import { renderArgs } from "../export/plan.ts";
import { withEngine } from "./engine";
import { checkPlayback, probe } from "./probe";
import { inputOptions, readProbe, record } from "./metadata.ts";
import { encodingProgress } from "../export/progress.ts";

//ファイル名に使用できない制御文字を置換する。
const invalidFilenameCharacters =
  // eslint-disable-next-line no-control-regex -- ファイル名に使用できない制御文字を意図的に検出する。
  /[\x00-\x1f\x7f/\\:*?"<>|\u202a-\u202e\u2066-\u2069]/g;
function filename(name: string): string {
  const base = [
    ...name
      .normalize("NFKC")
      .replace(invalidFilenameCharacters, "_")
      .replace(/^[. ]+|[. ]+$/g, "")
      .replace(/\.mp4$/i, "")
      .replace(/[. ]+$/g, ""),
  ]
    .slice(0, 70)
    .join("");
  return (
    (base && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])($|\.)/i.test(base)
      ? base
      : "reel") + ".mp4"
  );
}
export async function render(
  p: ExportPlan,
  name: string,
  signal: AbortSignal,
  note: (s: string) => void,
  progress: (percent: number) => void = () => {},
): Promise<ExportResult> {
  note("動画処理エンジンを準備しています");
  progress(5);
  const timed = AbortSignal.any([signal, AbortSignal.timeout(175_000)]);
  const { blob, m } = await withEngine(timed, 165_000, async (ff) => {
    note("元動画を読み込んでいます");
    for (const [i, src] of p.sources.entries()) {
      if (src.kind !== "local") throw new Error("元動画を取得してください");
      const bytes = new Uint8Array(await src.file.arrayBuffer());
      timed.throwIfAborted();
      await ff.writeFile(`input-${i}.mp4`, bytes);
      progress(5 + Math.floor(((i + 1) / p.sources.length) * 10));
    }
    note("場面をつないでいます");
    // progressの比率は入力と出力の長さが異なると正確でないため、timeを使う。
    const onProgress = ({ time }: { time: number }) => {
      if (!timed.aborted) progress(encodingProgress(time, p.frameCount));
    };
    ff.on("progress", onProgress);
    try {
      if ((await ff.exec(renderArgs(p))) !== 0)
        throw new Error("MP4を作れませんでした。元動画を確認してください");
    } finally {
      // 検査時のFFmpeg実行ではゲージを更新しない。
      ff.off("progress", onProgress);
    }
    progress(90);
    note("完成した動画を検査しています");
    const data = await ff.readFile("output.mp4");
    if (
      typeof data === "string" ||
      data.length === 0 ||
      data.length > 75_000_000
    )
      throw new Error("完成したファイルの容量が正しくありません");
    const probed = await probe(ff, "output.mp4");
    const raw = record(probed).streams;
    if (!Array.isArray(raw))
      throw new Error("完成した動画の情報を取得できません");
    const m = readProbe(probed, data.length);
    const streams: unknown[] = raw;
    const rows = streams.map(record),
      v = rows.find((x) => x.codec_type === "video"),
      a = rows.find((x) => x.codec_type === "audio");
    const audioDuration = a ? Number(a.duration) : 0;
    if (
      !v ||
      m.width !== 720 ||
      m.height !== 1280 ||
      m.rotation !== 0 ||
      m.sampleAspectRatio.num !== m.sampleAspectRatio.den ||
      m.fpsNum !== 30 * m.fpsDen ||
      Number(v.nb_frames) !== p.frameCount ||
      Math.abs(m.durationUs - (p.frameCount * 1_000_000) / 30) > 1 ||
      m.hasAudio !== p.audioPlan.enabled ||
      (a &&
        (a.sample_rate !== "48000" ||
          !Number.isFinite(audioDuration) ||
          Math.abs(audioDuration * 48000 - p.audioPlan.sampleCount) > 48))
    ) {
      throw new Error("完成したMP4の画面、音声、長さが計画と一致しません");
    }
    if (
      (await ff.exec([
        "-v",
        "error",
        "-xerror",
        "-threads",
        "1",
        ...inputOptions,
        "-i",
        "output.mp4",
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-f",
        "null",
        "-",
      ])) !== 0
    ) {
      throw new Error("完成したMP4を最後まで読み出せませんでした");
    }
    progress(95);
    return { blob: new Blob([new Uint8Array(data)], { type: "video/mp4" }), m };
  });
  const url = URL.createObjectURL(blob);
  try {
    await checkPlayback(url, timed);
    progress(98);
    return {
      blob,
      url,
      filename: filename(name),
      sizeBytes: blob.size,
      durationUs: m.durationUs,
      width: m.width,
      height: m.height,
      fps: 30,
      hasAudio: m.hasAudio,
    };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}
