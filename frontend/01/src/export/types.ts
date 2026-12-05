import type { Clip, MediaInfo } from "../editor/types";

//書き出しに使用する元動画の情報。kindによって端末内の動画とサーバーに保存済みの動画を区別する
export type ExportSource =
  | {
      kind: "local";
      id: string;
      file: File; //端末から選択した動画ファイル
      info: MediaInfo; //動画の長さ・解像度など
    }
  | {
      kind: "saved";
      id: string;
      sha256: string; //動画データの同一性や整合性を確認するためのハッシュ値
      info: MediaInfo;
    };

//場面ごとの書き出し。編集後の動画において、映像と音声をどの範囲に配置するかを管理する
export type ScenePlan = {
  clip: Readonly<Clip>; //編集対象のクリップ
  offsetUs: number; //完成動画における場面の開始位置（マイクロ秒）
  firstFrame: number; //書き出し映像の開始フレーム番号
  endFrame: number; //書き出し映像の終了境界フレーム番号
  firstSample: number; //書き出し音声の開始サンプル番号
  endSample: number; //書き出し音声の終了境界サンプル番号
};

//音声の書き出し
export type AudioPlan = {
  enabled: boolean; //音声を書き出すかどうか
  sampleRate: 48000; //サンプリング周波数を48,000Hzに固定する
  sampleCount: number; //書き出す音声の総サンプル数
};

//動画全体の書き出し。書き出し開始時点の編集内容や元動画、映像・音声の構成を管理する
export type ExportPlan = {
  runId: string; //書き出し処理ごとの識別ID
  revision: number; //書き出し開始時点の編集内容の番号
  projectId: string | null; //プロジェクトID（未選択の場合はnull）
  version: string | null; //プロジェクトのバージョン（存在しない場合はnull）
  scenes: readonly ScenePlan[]; //場面ごとの書き出し
  sources: readonly ExportSource[]; //書き出しに使用する元動画の一覧
  totalUs: number; //完成動画の合計時間（マイクロ秒）
  frameCount: number; //完成動画の総フレーム数
  audioPlan: Readonly<AudioPlan>; //音声の書き出し
};

//書き出し処理の進行状態
export type ExportStatus =
  | "idle" //書き出し前
  | "processing" //書き出し処理中
  | "completed" //書き出し成功
  | "failed" //書き出し失敗
  | "cancelled"; //書き出し中断

//書き出し完了後の動画情報で、完成動画のプレビューやダウンロードに使用する
export type ExportResult = {
  blob: Blob; //完成した動画のバイナリデータ
  url: string; //プレビューやダウンロードに使用するURL
  filename: string; //ダウンロード時のファイル名
  sizeBytes: number; //ファイルサイズ（バイト）
  durationUs: number; //動画の再生時間（マイクロ秒）
  width: number; //動画の横幅（ピクセル）
  height: number; //動画の縦幅（ピクセル）
  fps: number; //1秒間あたりのフレーム数
  hasAudio: boolean; //音声が含まれているかどうか
};
