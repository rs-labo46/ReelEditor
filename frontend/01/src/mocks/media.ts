import { HttpResponse } from "msw/http";
import { mockHttp as http } from "./persistence";
import { MAX_BYTES, MAX_US, MIN_US } from "../editor/edit";
import type { ClipInput } from "../types/save";
import { failure, input } from "./errors";
import { csrfOK, projectFor, userId } from "./projects";
import { mock, projectView, type MockSource } from "./state";

//MSWだけで使用する一時URL。バックエンドの署名付きURLとは別物。
const links = new Map<
  string,
  { sourceID: string; kind: "upload" | "read"; expires: number }
>();
const expiresInMs = 5 * 60_000;

//API応答から動画の実データと内部管理の情報を除外する。
function view(source: MockSource) {
  const { bytes: _bytes, projectID: _projectID, ...publicSource } = source;
  void _bytes;
  void _projectID;
  return publicSource;
}
function sourceFor(
  request: Request,
  projectID: string,
  sourceID: string,
): MockSource | null {
  const id = userId(request);
  if (!id || !projectFor(id, projectID)) return null;
  const source = mock.sources.get(sourceID);
  return source?.projectID === projectID ? source : null;
}
function url(request: Request, sourceID: string, kind: "upload" | "read") {
  const token = crypto.randomUUID();
  links.set(token, { sourceID, kind, expires: Date.now() + expiresInMs });
  return {
    url: `${new URL(request.url).origin}/__local-storage/${encodeURIComponent(sourceID)}?token=${encodeURIComponent(token)}`,
    expires_at: new Date(Date.now() + expiresInMs).toISOString(),
  };
}
function linkSource(
  request: Request,
  sourceID: string,
  kind: "upload" | "read",
): MockSource | null {
  const token = new URL(request.url).searchParams.get("token");
  const signed = token ? links.get(token) : undefined;
  if (
    !signed ||
    signed.sourceID !== sourceID ||
    signed.kind !== kind ||
    signed.expires <= Date.now()
  )
    return null;
  const source = mock.sources.get(sourceID);
  return source && !source.delete_pending ? source : null;
}
function validClip(value: unknown): value is ClipInput {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const clip = value as Record<string, unknown>;
  return (
    typeof clip.source_id === "string" &&
    ["start_us", "end_us", "crop_x", "crop_y"].every(
      (key) =>
        typeof clip[key] === "number" &&
        Number.isSafeInteger(clip[key]) &&
        (clip[key] as number) >= 0,
    ) &&
    (clip.crop_x as number) <= 10000 &&
    (clip.crop_y as number) <= 10000
  );
}

export const mediaHandlers = [
  //元動画の予約。リクエストキーの再送は同じ素材を返す。
  http.post("/api/projects/:projectId/sources", async ({ request, params }) => {
    const id = userId(request);
    if (!id) return failure(401, "AUTH_REQUIRED", "ログインが必要です");
    if (!csrfOK(request))
      return failure(403, "CSRF_INVALID", "CSRFの確認に失敗しました");
    const projectID = params.projectId;
    if (typeof projectID !== "string" || !projectFor(id, projectID))
      return failure(404, "NOT_FOUND", "プロジェクトがありません");
    const body = input(await request.json().catch(() => null));
    if (
      typeof body?.request_key !== "string" ||
      body.request_key.length < 8 ||
      body.request_key.length > 128 ||
      typeof body.original_name !== "string" ||
      body.original_name.length < 1 ||
      body.original_name.length > 255 ||
      !body.original_name.toLowerCase().endsWith(".mp4")
    ) {
      return failure(
        400,
        "INVALID_INPUT",
        "元動画の名前または作成キーが不正です",
      );
    }
    const key = `${id}:${projectID}:${body.request_key}`;
    const old = mock.sourceRequests.get(key);
    if (old) {
      if (old.name !== body.original_name)
        return failure(409, "IDEMPOTENCY_CONFLICT", "キーが重複しました");
      const found = mock.sources.get(old.sourceID);
      if (!found)
        return failure(409, "IDEMPOTENCY_CONFLICT", "保存枠が失効しました");
      return HttpResponse.json({
        source: view(found),
        upload:
          found.state === "reserved"
            ? {
                ...url(request, found.id, "upload"),
                method: "PUT",
                headers: [{ name: "Content-Type", value: "video/mp4" }],
              }
            : null,
      });
    }
    if (
      [...mock.sources.values()].filter(
        (s) => s.projectID === projectID && !s.delete_pending,
      ).length >= 3
    ) {
      return failure(409, "SOURCE_LIMIT", "元動画は最大3本です");
    }
    const sourceID = String(mock.nextSource++);
    const source: MockSource = {
      id: sourceID,
      projectID,
      original_name: body.original_name,
      state: "reserved",
      size_bytes: null,
      duration_us: null,
      width: null,
      height: null,
      rotation: null,
      fps_num: null,
      fps_den: null,
      sar_num: null,
      sar_den: null,
      video_origin_us: null,
      audio_offset_us: null,
      audio_layout: null,
      has_audio: null,
      sha256: null,
      failure_code: null,
      delete_pending: false,
      upload_expires_at: new Date(Date.now() + expiresInMs).toISOString(),
      bytes: null,
    };
    mock.sources.set(sourceID, source);
    mock.sourceRequests.set(key, { sourceID, name: body.original_name });
    return HttpResponse.json(
      {
        source: view(source),
        upload: {
          ...url(request, sourceID, "upload"),
          method: "PUT",
          headers: [{ name: "Content-Type", value: "video/mp4" }],
        },
      },
      { status: 201 },
    );
  }),
  //元動画の検査結果を取得する。
  http.get(
    "/api/projects/:projectId/sources/:sourceId",
    ({ request, params }) => {
      const projectID = params.projectId;
      const sourceID = params.sourceId;
      if (!userId(request))
        return failure(401, "AUTH_REQUIRED", "ログインが必要です");
      if (typeof projectID !== "string" || typeof sourceID !== "string")
        return failure(400, "INVALID_INPUT", "IDが不正です");
      const source = sourceFor(request, projectID, sourceID);
      return source
        ? HttpResponse.json({ source: view(source) })
        : failure(404, "NOT_FOUND", "元動画がありません");
    },
  ),
  //送信終了時にサーバー側の形式検査を模擬する。検査結果の申告だけではreadyにしない。
  http.post(
    "/api/projects/:projectId/sources/:sourceId/complete",
    async ({ request, params }) => {
      if (!userId(request))
        return failure(401, "AUTH_REQUIRED", "ログインが必要です");
      if (!csrfOK(request))
        return failure(403, "CSRF_INVALID", "CSRFの確認に失敗しました");
      const projectID = params.projectId;
      const sourceID = params.sourceId;
      if (typeof projectID !== "string" || typeof sourceID !== "string")
        return failure(400, "INVALID_INPUT", "IDが不正です");
      const source = sourceFor(request, projectID, sourceID);
      if (!source) return failure(404, "NOT_FOUND", "元動画がありません");
      if (source.state !== "reserved" || !source.bytes)
        return HttpResponse.json({ source: view(source) });
      source.state = "validating";
      try {
        const { probeLocalFile } = await import("../media/probe");
        const file = new File([source.bytes], source.original_name, {
          type: "video/mp4",
        });
        const info = await probeLocalFile(file, AbortSignal.timeout(90_000));
        const digest = new Uint8Array(
          await crypto.subtle.digest("SHA-256", source.bytes),
        );
        Object.assign(source, {
          state: "ready" as const,
          size_bytes: file.size,
          duration_us: info.durationUs,
          width: info.width,
          height: info.height,
          rotation: info.rotation,
          fps_num: info.fpsNum,
          fps_den: info.fpsDen,
          sar_num: info.sampleAspectRatio.num,
          sar_den: info.sampleAspectRatio.den,
          video_origin_us: info.videoOriginUs,
          audio_offset_us: info.audioOffsetUs,
          audio_layout: info.hasAudio ? info.audioLayout : "",
          has_audio: info.hasAudio,
          sha256: [...digest]
            .map((x) => x.toString(16).padStart(2, "0"))
            .join(""),
        });
      } catch {
        source.state = "invalid";
        source.failure_code = "MEDIA_INVALID";
        source.bytes = null;
      }
      return HttpResponse.json({ source: view(source) });
    },
  ),
  //保存済み動画の読み込み用リンクを作成する。
  http.postRead(
    "/api/projects/:projectId/sources/:sourceId/read-url",
    ({ request, params }) => {
      if (!userId(request))
        return failure(401, "AUTH_REQUIRED", "ログインが必要です");
      if (!csrfOK(request))
        return failure(403, "CSRF_INVALID", "CSRFの確認に失敗しました");
      const projectID = params.projectId;
      const sourceID = params.sourceId;
      if (typeof projectID !== "string" || typeof sourceID !== "string")
        return failure(400, "INVALID_INPUT", "IDが不正です");
      const source = sourceFor(request, projectID, sourceID);
      if (!source || source.state !== "ready" || !source.bytes)
        return failure(404, "NOT_FOUND", "動画がありません");
      return HttpResponse.json(url(request, sourceID, "read"));
    },
  ),
  //完成した編集情報を版番号で競合検査して保存する。
  http.put("/api/projects/:projectId/edit", async ({ request, params }) => {
    const id = userId(request);
    if (!id) return failure(401, "AUTH_REQUIRED", "ログインが必要です");
    if (!csrfOK(request))
      return failure(403, "CSRF_INVALID", "CSRFの確認に失敗しました");
    const projectID = params.projectId;
    if (typeof projectID !== "string")
      return failure(400, "INVALID_INPUT", "IDが不正です");
    const project = projectFor(id, projectID);
    if (!project) return failure(404, "NOT_FOUND", "プロジェクトがありません");
    const body = input(await request.json().catch(() => null));
    if (
      typeof body?.version !== "string" ||
      !Array.isArray(body.clips) ||
      body.clips.length > 3 ||
      !body.clips.every(validClip)
    ) {
      return failure(400, "INVALID_INPUT", "編集内容が不正です");
    }
    if (body.version !== project.version)
      return failure(409, "VERSION_CONFLICT", "他の操作で更新されています");
    const clips: ClipInput[] = body.clips;
    let sum = 0;
    for (const c of clips) {
      const source = mock.sources.get(c.source_id);
      if (
        !source ||
        source.projectID !== projectID ||
        source.state !== "ready" ||
        source.delete_pending ||
        source.duration_us === null ||
        c.start_us >= c.end_us ||
        c.end_us > source.duration_us ||
        c.end_us - c.start_us < 1_000_000 / 30
      ) {
        return failure(
          400,
          "INVALID_INPUT",
          "元動画と切り出し範囲を確認してください",
        );
      }
      sum += c.end_us - c.start_us;
    }
    if (clips.length > 0 && (sum < MIN_US || sum > MAX_US))
      return failure(400, "INVALID_INPUT", "完成動画は1〜15秒です");
    mock.clips.set(
      projectID,
      clips.map((c) => ({ ...c })),
    );
    project.version = String(Number(project.version) + 1);
    project.updated_at = new Date().toISOString();
    return HttpResponse.json({ project: projectView(project), clips });
  }),
  //編集内容から外した元動画の削除を受け付ける。
  http.delete(
    "/api/projects/:projectId/sources/:sourceId",
    async ({ request, params }) => {
      const id = userId(request);
      if (!id) return failure(401, "AUTH_REQUIRED", "ログインが必要です");
      if (!csrfOK(request))
        return failure(403, "CSRF_INVALID", "CSRFの確認に失敗しました");
      const projectID = params.projectId;
      const sourceID = params.sourceId;
      if (typeof projectID !== "string" || typeof sourceID !== "string")
        return failure(400, "INVALID_INPUT", "IDが不正です");
      const project = projectFor(id, projectID);
      const source = sourceFor(request, projectID, sourceID);
      if (!project || !source)
        return failure(404, "NOT_FOUND", "元動画がありません");
      const body = input(await request.json().catch(() => null));
      if (typeof body?.version !== "string")
        return failure(400, "INVALID_INPUT", "版番号が不正です");
      if (body.version !== project.version)
        return failure(409, "VERSION_CONFLICT", "他の操作で更新されています");
      if (
        (mock.clips.get(projectID) ?? []).some((c) => c.source_id === sourceID)
      )
        return failure(409, "SOURCE_IN_USE", "編集中の元動画は削除できません");
      source.delete_pending = true;
      source.bytes = null; //削除受付済みの実データは開発用DBにも残さない。
      project.version = String(Number(project.version) + 1);
      project.updated_at = new Date().toISOString();
      return HttpResponse.json(
        { status: "deleting", version: project.version },
        { status: 202 },
      );
    },
  ),
  //一時リンクにはBearer Tokenを使わず、短い期限と推測困難なトークンを使用。
  http.put("/__local-storage/:sourceId", async ({ request, params }) => {
    const sourceID = params.sourceId;
    if (typeof sourceID !== "string")
      return failure(400, "INVALID_INPUT", "IDが不正です");
    const source = linkSource(request, sourceID, "upload");
    if (!source || source.state !== "reserved")
      return failure(403, "UPLOAD_FORBIDDEN", "送信リンクが利用できません");
    if (request.headers.get("content-type") !== "video/mp4")
      return failure(415, "MEDIA_INVALID", "MP4のみ送信できます");
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength < 1 || bytes.byteLength > MAX_BYTES)
      return failure(413, "SOURCE_TOO_LARGE", "25MB以下で送信してください");
    const used = [...mock.sources.values()]
      .filter(
        (s) =>
          s.projectID === source.projectID &&
          s.id !== sourceID &&
          !s.delete_pending,
      )
      .reduce((total, s) => total + (s.size_bytes ?? 0), 0);
    if (used + bytes.byteLength > 75_000_000)
      return failure(413, "STORAGE_LIMIT", "容量の上限を超えています");
    source.bytes = bytes;
    return new HttpResponse(null, { status: 200 });
  }),
  http.get("/__local-storage/:sourceId", ({ request, params }) => {
    const sourceID = params.sourceId;
    if (typeof sourceID !== "string")
      return failure(400, "INVALID_INPUT", "IDが不正です");
    const source = linkSource(request, sourceID, "read");
    if (!source || source.state !== "ready" || !source.bytes)
      return failure(403, "READ_FORBIDDEN", "動画を取得できません");
    return new HttpResponse(new Blob([source.bytes], { type: "video/mp4" }), {
      headers: { "Content-Type": "video/mp4", "Cache-Control": "no-store" },
    });
  }),
];
