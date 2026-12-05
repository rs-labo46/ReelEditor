import type { Project } from "./project";

//保存する1場面の情報。単位はマイクロ秒。
export type ClipInput = {
  source_id: string;
  start_us: number;
  end_us: number;
  crop_x: number;
  crop_y: number;
};

//ストレージ上の元動画とサーバー側の検証情報。
export type Source = {
  id: string;
  original_name: string;
  state: "reserved" | "validating" | "ready" | "invalid" | "expired";
  size_bytes: number | null;
  duration_us: number | null;
  width: number | null;
  height: number | null;
  rotation: number | null;
  fps_num: number | null;
  fps_den: number | null;
  sar_num: number | null;
  sar_den: number | null;
  video_origin_us: number | null;
  audio_offset_us: number | null;
  audio_layout: string | null;
  has_audio: boolean | null;
  sha256: string | null;
  failure_code: string | null;
  delete_pending: boolean;
  upload_expires_at: string | null;
};
export type Detail = {
  project: Project;
  sources: Source[];
  clips: ClipInput[];
};
export type Link = { url: string; expires_at: string };
export type Upload = Link & {
  method: string;
  headers: { name: string; value: string }[];
};

export type ReserveSourceInput = { request_key: string; original_name: string };
export type SaveEditInput = { version: string; clips: ClipInput[] };
export type DeleteSourceInput = { version: string };

export type ReservedSource = { source: Source; upload: Upload | null };
export type SavedEdit = { project: Project; clips: ClipInput[] };
