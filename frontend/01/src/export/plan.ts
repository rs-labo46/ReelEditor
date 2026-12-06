import type { Clip, EditState } from "../editor/types";
import type { ScenePlan, ExportPlan } from "./types";
import { checkEdit, cropRect, totalUs } from "../editor/edit.ts";
import { inputOptions } from "../media/metadata.ts";

//各場面を完成動画のどの位置に配置するか計算する
export function planScenes(clips: readonly Clip[]): ScenePlan[] {
  //書き出せる場面数を1-3個に制限する
  if (clips.length < 1 || clips.length > 3) {
    throw new Error("場面数が範囲外である");
  }

  //完成動画における現在の場面の開始位置
  let offsetUs = 0;

  //各クリップから場面ごとの書き出し計画を作成する
  const scenes = clips.map((clip) => {
    //開始時刻・終了時刻が安全な整数であるか、時刻の範囲や前後関係が正しいか検証する
    if (
      !Number.isSafeInteger(clip.startUs) ||
      !Number.isSafeInteger(clip.endUs) ||
      clip.startUs < 0 ||
      clip.endUs > 60_000_000 ||
      clip.startUs >= clip.endUs
    ) {
      throw new Error("場面の時刻が不正である");
    }

    //完成動画における現在の場面の終了位置
    //現在の開始位置+クリップの再生時間
    const endUs = offsetUs + clip.endUs - clip.startUs;

    const scene: ScenePlan = {
      //元のクリップとは別のオブジェクトとして保持する
      clip: { ...clip },

      //完成動画における場面の開始位置
      offsetUs,

      //30fpsを基準に映像の開始・終了境界を計算する
      //マイクロ秒から秒へ変換し、小数点以下を切り上げる
      firstFrame: Math.ceil((offsetUs * 30) / 1_000_000),
      endFrame: Math.ceil((endUs * 30) / 1_000_000),

      //48kHzを基準に音声の開始・終了境界を計算する
      //サンプル数は整数にするため四捨五入する
      firstSample: Math.round((offsetUs * 48000) / 1_000_000),
      endSample: Math.round((endUs * 48000) / 1_000_000),
    };

    //現在の場面の終了位置を次の場面の開始位置にする
    offsetUs = endUs;

    return scene;
  });

  //完成動画の合計時間を1秒以上15秒以下に制限する
  if (offsetUs < 1_000_000 || offsetUs > 15_000_000) {
    throw new Error("完成動画は1秒以上15秒以下にする");
  }

  return scenes;
}

//現在の編集状態から動画全体の書き出し計画を作成する
export function createPlan(s: EditState): ExportPlan {
  //編集内容が書き出し可能な状態であるか検証する
  checkEdit(s, false);

  //場面ごとの書き出し計画を作成し、最後の場面を取得する
  const scenes = planScenes(s.clips),
    last = scenes.at(-1);

  //最後の場面が存在しない場合は処理を中断する
  if (!last) throw new Error("場面を追加してください");

  //実際に編集で使用している元動画だけを抽出する
  const sources = s.sources
    .filter((src) => scenes.some((x) => x.clip.sourceId === src.localId))
    .map((src) => ({
      //端末内の動画として扱う
      kind: "local" as const,
      id: src.localId,
      file: src.file, //書き出しに使用する元動画ファイル

      //動画情報をコピーして書き出し開始時点の情報を保持する
      info: {
        ...src.info,

        //ネストされた画素比の情報もコピーする
        sampleAspectRatio: { ...src.info.sampleAspectRatio },
      },
    }));

  return {
    //書き出し処理ごとに一意のIDを生成する
    runId: crypto.randomUUID(),

    //書き出し開始時点の編集内容の番号
    revision: s.revision,

    //この関数ではプロジェクト情報を設定しない
    projectId: null,
    version: null,

    //場面ごとの書き出し計画
    scenes,

    //書き出しに必要な元動画
    sources,

    //編集後の動画の合計時間
    totalUs: totalUs(s.clips),

    //最後の場面の終了境界を動画全体のフレーム数とする
    frameCount: last.endFrame,

    //音声全体の書き出し計画
    audioPlan: {
      //元動画のうち1つでも音声が存在すれば音声を有効にする
      enabled: sources.some((s) => s.info.hasAudio),

      //サンプリング周波数を48kHzに固定する
      sampleRate: 48000,

      //1フレームあたり1600サンプルとして計算する
      //48000Hz ÷ 30fps = 1600
      sampleCount: last.endFrame * 1600,
    },
  };
}

//FFmpegのfilter_complexに渡す加工処理を組み立てる
function filters(p: ExportPlan): string {
  //FFmpegの加工処理、映像ラベル、音声ラベルを管理する
  const graph: string[] = [],
    video: string[] = [],
    audio: string[] = [];

  //1つでもステレオ音声が存在するか確認する
  const stereo = p.sources.some((s) => s.info.audioLayout === "stereo");

  //完成動画の音声チャンネルを統一する
  const layout = stereo ? "stereo" : "mono";

  //音声形式を統一するためのFFmpegフィルター
  //fltp：浮動小数点形式の音声データ
  //48000：サンプリング周波数
  //layout：モノラルまたはステレオ
  const audioFmt = `aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=${layout}`;

  //場面ごとに映像と音声の加工処理を作成する
  for (const [i, scene] of p.scenes.entries()) {
    //c：現在のクリップ
    //j：使用する元動画の配列番号
    //m：元動画のメディア情報
    const c = scene.clip,
      j = p.sources.findIndex((x) => x.id === c.sourceId),
      m = p.sources[j]?.info;

    //対応する元動画が存在しない場合は処理を中断する
    if (!m) throw new Error("場面の元動画が見つかりません");

    //現在の場面に必要な映像フレーム数
    const frames = scene.endFrame - scene.firstFrame;

    //映像フレームが存在する場合のみ映像処理を作成する
    if (frames > 0) {
      //縦画面720×1280に合わせるための拡大サイズと切り抜き位置を計算する
      const rect = cropRect(
        m.width, //元動画の横幅
        m.height, //元動画の縦幅
        m.rotation, //動画の回転角度
        m.sampleAspectRatio.num / m.sampleAspectRatio.den, //画素比
        c.cropX, //横方向の切り抜き位置
        c.cropY, //縦方向の切り抜き位置
      );

      //過度に大きな映像サイズでの書き出しを制限する
      if (rect.fullW > 8192 || rect.fullH > 8192)
        throw new Error("この画素比では書き出せません");

      //時刻の計算単位を90MHzに統一する
      //1マイクロ秒 = 90tick
      //30fpsの1フレーム = 3,000,000tick
      //元動画の開始時刻と完成動画のフレーム位置を調整する
      const ticks =
        (c.startUs - scene.offsetUs) * 90 + scene.firstFrame * 3_000_000;

      //場面の再生時間をtickに変換し、1フレーム分の余裕を加える
      const end = (c.endUs - c.startUs) * 90 + 3_000_000;

      //映像の加工処理を追加する
      //settb：映像の時間単位を変更する
      //setpts：映像の再生時刻を調整する
      //trim：必要な映像範囲を切り出す
      //fps：30fpsに統一する
      //tpad：末尾のフレームを複製して不足に備える
      //scale：映像のサイズを変更する
      //crop：720×1280の縦画面に切り抜く
      //setsar：画素比を1:1に統一する
      //format：映像のピクセル形式を統一する
      graph.push(
        `[${j}:v:0]settb=1/90000000,setpts=PTS-STARTPTS-(${ticks}),trim=end_pts=${end},fps=30:start_time=0:round=up:eof_action=pass,tpad=stop_mode=clone:stop_duration=1,trim=end_frame=${frames},scale=${rect.fullW}:${rect.fullH},crop=720:1280:${rect.x}:${rect.y}:exact=1,setsar=1,format=yuv420p,setpts=PTS-STARTPTS[v${i}]`,
      );

      //加工済み映像の識別ラベルを保持する
      video.push(`[v${i}]`);
    }

    //現在の場面に必要な音声サンプル数
    const samples = scene.endSample - scene.firstSample;

    //音声が無効、または必要なサンプル数が0以下の場合は現在の場面の音声処理をスキップする
    if (!p.audioPlan.enabled || samples <= 0) continue;

    //現在の場面と同じ長さの無音データを生成するフィルター。音声が存在しない場面や音声の不足部分に使用する
    const silence = `anullsrc=r=48000:cl=${layout},atrim=end_sample=${samples},${audioFmt}`;

    //映像の開始位置と音声の開始位置のずれを計算する。マイクロ秒から音声サンプル数に変換する
    const offset = Math.round(
      (((m.audioOffsetUs ?? 0) - c.startUs) * 48000) / 1_000_000,
    );

    //元動画に音声が存在しない場合、または音声の開始位置が場面の範囲外の場合は無音にする
    if (!m.hasAudio || offset >= samples) graph.push(`${silence}[a${i}]`);
    else {
      //対応する音声チャンネルをモノラル・ステレオに制限する
      if (m.audioLayout !== "mono" && m.audioLayout !== "stereo")
        throw new Error("この音声配置には対応していません");

      //start：音声の先頭から切り取るサンプル数
      //lead：音声の先頭に追加する無音のサンプル数
      const start = Math.max(0, -offset),
        lead = Math.max(0, offset);

      //完成動画がステレオの場合、
      //モノラル音声を左右両方のチャンネルに割り当てる
      const map =
        stereo && m.audioLayout === "mono" ? ",pan=stereo|c0=c0|c1=c0" : "";

      //場面と同じ長さの無音データを生成する
      //zは無音データを識別するためのラベル
      graph.push(`${silence}[z${i}]`);

      //元動画の音声を加工する
      //asetpts：音声の再生時刻を調整する
      //aresample：サンプリング周波数と時刻を調整する
      //atrim：必要な音声範囲を切り出す
      //pan：必要に応じてステレオへ変換する
      //aformat：音声形式を統一する
      //adelay：音声の開始位置を遅らせる
      graph.push(
        `[${j}:a:0]asetpts=PTS-STARTPTS,aresample=48000:async=1:first_pts=0,atrim=start_sample=${start}:end_sample=${start + samples - lead},asetpts=PTS-STARTPTS${map},${audioFmt},adelay=${lead}S:all=1[t${i}]`,
      );

      //無音データと加工済み音声を合成する
      //amix：2つの音声を合成する
      //duration=first：最初の入力の長さに合わせる
      //normalize=0：自動的な音量調整を無効にする
      //atrim：必要なサンプル数に制限する
      //asetpts：再生開始時刻を調整する
      graph.push(
        `[z${i}][t${i}]amix=inputs=2:duration=first:normalize=0:dropout_transition=0,atrim=end_sample=${samples},asetpts=PTS-STARTPTS[a${i}]`,
      );
    }

    //加工済み音声の識別ラベルを保持する
    audio.push(`[a${i}]`);
  }

  //加工済みの各場面の映像を順番に連結する
  //concat：複数の映像を連結する
  //v=1：映像を1つ出力する
  //a=0：音声を出力しない
  //settb=1/30：時間単位を30fpsに合わせる
  //setpts=N：フレーム番号に基づいて再生時刻を設定する
  //vout：完成した映像の識別ラベル
  graph.push(
    `${video.join("")}concat=n=${video.length}:v=1:a=0,settb=1/30,setpts=N[vout]`,
  );

  //音声が有効な場合は各場面の音声も連結する
  if (p.audioPlan.enabled) {
    //concat：各場面の音声を連結する
    //apad：不足する音声を無音で補う
    //atrim：予定した総サンプル数に制限する
    //asettb：音声の時間単位を設定する
    //asetpts：サンプル番号に基づいて再生時刻を設定する
    //aout：完成した音声の識別ラベル
    graph.push(
      `${audio.join("")}concat=n=${audio.length}:v=0:a=1,apad=whole_len=${p.audioPlan.sampleCount},atrim=end_sample=${p.audioPlan.sampleCount},asettb=1/48000,asetpts=N[aout]`,
    );
  }

  //各加工処理をセミコロンで連結し、FFmpegに渡せる1つのフィルターグラフにする
  return graph.join(";");
}
//書き出し計画からFFmpegに渡すコマンド引数を作成する
export function renderArgs(p: ExportPlan): string[] {
  const args = [
    "-v",
    "error", //エラーレベルのログのみを出力する
    "-xerror", //エラーが発生した場合は処理を中断する
    "-filter_complex_threads",
    "1", //フィルターの処理スレッド数を制限する
  ];

  //書き出しに使用する元動画を入力ファイルとして指定する
  for (const [i] of p.sources.entries())
    args.push(
      "-threads",
      "1", //入力側のデコードスレッド数を制限する
      ...inputOptions, //元動画を読み込むための共通設定
      "-i",
      `input-${i}.mp4`, //入力ファイル名
    );

  //映像・音声の加工処理を指定する
  //加工後の映像[vout]を書き出し対象とする
  args.push("-filter_complex", filters(p), "-map", "[vout]");

  //音声が有効な場合のみ音声を書き出す
  if (p.audioPlan.enabled)
    args.push(
      "-map",
      "[aout]", //加工後の音声を出力対象にする
      "-c:a",
      "aac", //音声コーデックをAACにする
      "-b:a",
      "160k", //音声ビットレートを160kbpsに設定する
      "-ar",
      "48000", //サンプリング周波数を48kHzにする
    );

  //完成動画の出力設定
  args.push(
    "-map_metadata",
    "-1", //元動画のメタデータの自動コピーを無効にする

    "-map_chapters",
    "-1", //元動画のチャプター情報を引き継がない

    "-c:v",
    "libx264", //H.264形式で映像を圧縮する

    "-preset",
    "veryfast", //エンコード速度を優先する設定

    "-crf",
    "23", //映像の圧縮品質を設定する

    "-threads",
    "1", //エンコードのスレッド数を制限する

    "-pix_fmt",
    "yuv420p", //再生互換性を考慮したピクセル形式

    "-r",
    "30", //フレームレートを30fpsにする

    "-video_track_timescale",
    "30000", //MP4内の映像トラックの時間単位を設定する

    "-movflags",
    "+faststart", //動画の管理情報を先頭に配置し、再生開始を早める

    "output.mp4", //完成動画の出力ファイル名
  );

  //FFmpegに渡すコマンド引数の配列を返す
  return args;
}
