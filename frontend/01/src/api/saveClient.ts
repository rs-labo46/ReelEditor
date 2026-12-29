import { sessionHttp } from "../auth/session";
import type {
  ClipInput,
  DeleteSourceInput,
  Detail,
  Link,
  ReservedSource,
  ReserveSourceInput,
  SavedEdit,
  SaveEditInput,
  Source,
  Upload,
} from "../types/save";
import { ApiError } from "./errors";
import { integer, invalidResponse, nat, nullable, record, str } from "./parse";
import { parseProject } from "./projectParser";

function clip(value: unknown): ClipInput {
  const c = record(value);
  return {
    source_id: str(c.source_id),
    start_us: nat(c.start_us),
    end_us: nat(c.end_us),
    crop_x: nat(c.crop_x),
    crop_y: nat(c.crop_y),
  };
}
function source(value: unknown): Source {
  const s = record(value);
  if (
    !["reserved", "validating", "ready", "invalid", "expired"].includes(
      str(s.state),
    )
  )
    throw invalidResponse("元動画の状態が不正です");
  if (typeof s.delete_pending !== "boolean")
    throw invalidResponse("削除状態が不正です");
  return {
    id: str(s.id),
    original_name: str(s.original_name),
    state: s.state as Source["state"],
    size_bytes: nullable(s.size_bytes, nat),
    duration_us: nullable(s.duration_us, nat),
    width: nullable(s.width, nat),
    height: nullable(s.height, nat),
    rotation: nullable(s.rotation, nat),
    fps_num: nullable(s.fps_num, nat),
    fps_den: nullable(s.fps_den, nat),
    sar_num: nullable(s.sar_num, nat),
    sar_den: nullable(s.sar_den, nat),
    video_origin_us: nullable(s.video_origin_us, integer),
    audio_offset_us: nullable(s.audio_offset_us, integer),
    audio_layout: nullable(s.audio_layout, str),
    has_audio: nullable(s.has_audio, (x) => {
      if (typeof x !== "boolean") throw invalidResponse("音声情報が不正です");
      return x;
    }),
    sha256: nullable(s.sha256, str),
    failure_code: nullable(s.failure_code, str),
    delete_pending: s.delete_pending,
    upload_expires_at: nullable(s.upload_expires_at, str),
  };
}
function clips(value: unknown): ClipInput[] {
  if (!Array.isArray(value) || value.length > 3)
    throw invalidResponse("場面一覧が不正です");
  return value.map(clip);
}
function sources(value: unknown): Source[] {
  if (!Array.isArray(value) || value.length > 3)
    throw invalidResponse("素材一覧が不正です");
  return value.map(source);
}
function link(value: unknown): Link {
  const r = record(value);
  return { url: str(r.url), expires_at: str(r.expires_at) };
}
function pid(id: string): string {
  if (!/^[1-9][0-9]*$/.test(id))
    throw new ApiError({ kind: "INVALID_INPUT" }, "IDの形式が不正です");
  return encodeURIComponent(id);
}
function path(projectID: string, sourceID?: string): string {
  return `/projects/${pid(projectID)}/sources${sourceID === undefined ? "" : `/${pid(sourceID)}`}`;
}

//プロジェクトの編集情報・元動画の状態を取得する。
export async function detail(
  projectID: string,
  exportVersion?: string,
): Promise<Detail> {
  if (
    exportVersion !== undefined &&
    (!/^[1-9][0-9]{0,18}$/.test(exportVersion) ||
      BigInt(exportVersion) > 9223372036854775807n)
  )
    throw new ApiError({ kind: "INVALID_INPUT" }, "版番号が不正です");
  const query =
    exportVersion === undefined ? "" : `?export_version=${pid(exportVersion)}`;
  const r = record(
    await sessionHttp(`/projects/${pid(projectID)}${query}`, "GET"),
  );
  return {
    project: parseProject(r.project),
    sources: sources(r.sources),
    clips: clips(r.clips),
  };
}
//保存枠と一時的なアップロード先を取得する。
export async function reserve(
  projectID: string,
  key: string,
  name: string,
  signal: AbortSignal,
): Promise<ReservedSource> {
  const body: ReserveSourceInput = { request_key: key, original_name: name };
  const r = record(await sessionHttp(path(projectID), "POST", body, signal));
  let upload: Upload | null = null;
  if (r.upload !== null) {
    const u = record(r.upload);
    if (!Array.isArray(u.headers) || u.headers.length > 4)
      throw invalidResponse("アップロード設定が不正です");
    upload = {
      ...link(u),
      method: str(u.method),
      headers: u.headers.map((row: unknown) => {
        const h = record(row);
        return { name: str(h.name), value: str(h.value) };
      }),
    };
  }
  return { source: source(r.source), upload };
}
//現在の検査状態を取得する。
export async function getSource(
  projectID: string,
  sourceID: string,
  signal: AbortSignal,
): Promise<Source> {
  return source(
    record(
      await sessionHttp(path(projectID, sourceID), "GET", undefined, signal),
    ).source,
  );
}
//到着を通知し、検査を開始する。
export async function complete(
  projectID: string,
  sourceID: string,
  signal: AbortSignal,
): Promise<Source> {
  return source(
    record(
      await sessionHttp(
        path(projectID, sourceID) + "/complete",
        "POST",
        undefined,
        signal,
      ),
    ).source,
  );
}
//保存済み動画を一時的に取得できるURLを発行する。
export async function readURL(
  projectID: string,
  sourceID: string,
  signal: AbortSignal,
): Promise<Link> {
  return link(
    await sessionHttp(
      path(projectID, sourceID) + "/read-url",
      "POST",
      undefined,
      signal,
    ),
  );
}
//空のプロジェクトへ編集データを保存する場合も番号を検証する。
export async function save(
  projectID: string,
  version: string,
  items: ClipInput[],
  signal: AbortSignal,
): Promise<SavedEdit> {
  const body: SaveEditInput = { version, clips: items };
  const r = record(
    await sessionHttp(`/projects/${pid(projectID)}/edit`, "PUT", body, signal),
  );
  return { project: parseProject(r.project), clips: clips(r.clips) };
}
//削除を要求する。実ファイルの削除完了とは区別する。
export async function deleteSource(
  projectID: string,
  sourceID: string,
  version: string,
  signal: AbortSignal,
): Promise<string> {
  const body: DeleteSourceInput = { version };
  const r = record(
    await sessionHttp(path(projectID, sourceID), "DELETE", body, signal),
  );
  if (r.status !== "deleting")
    throw invalidResponse("元動画の削除受付を確認できません");
  return str(r.version);
}
//保存用処理が依存するAPI。
export const saveAPI = { reserve, source: getSource, complete, readURL, save };
export type SaveAPI = typeof saveAPI;
