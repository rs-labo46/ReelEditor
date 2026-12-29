import { HttpResponse } from "msw/http";
import { mockHttp as http } from "./persistence";
import { mock, mockStage, projectView, type MockProject } from "./state";
import { failure, input } from "./errors";

//プロジェクトの所有者・作成キーもMSWの永続化対象にする。
const MAX_PROJECTS = 2;

export function userId(request: Request): string | null {
  if (!mock.active || mock.deleting || !mock.user) return null;
  if (request.headers.get("authorization") !== `Bearer ${mock.access}`)
    return null;
  return mock.user.id;
}
export function csrfOK(request: Request): boolean {
  return request.headers.get("x-csrf-token") === mock.csrf;
}
function listFor(id: string): MockProject[] {
  return [...mock.projects.values()].filter(
    (p) => mock.owners.get(p.id) === id,
  );
}
export function projectFor(
  id: string,
  projectId: string,
): MockProject | undefined {
  if (mock.owners.get(projectId) !== id) return undefined;
  return mock.projects.get(projectId);
}
function cleanName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.trim();
  return name.length > 0 && name.length <= 50 ? name : null;
}

export const projectHandlers = [
  http.get("/api/projects", ({ request }) => {
    const id = userId(request);
    if (!id) return failure(401, "AUTH_REQUIRED", "ログインが必要です");
    const projects = listFor(id).map(projectView);
    return HttpResponse.json({
      projects,
      used_slots: projects.length,
      deleting_count: 0,
      limit: MAX_PROJECTS,
    });
  }),

  http.post("/api/projects", async ({ request }) => {
    const id = userId(request);
    if (!id) return failure(401, "AUTH_REQUIRED", "ログインが必要です");
    if (!csrfOK(request))
      return failure(403, "CSRF_INVALID", "CSRF確認値が一致しません");
    const body = input(await request.json().catch(() => null));
    const name = cleanName(body?.name);
    const key = body?.create_key;
    if (
      !name ||
      typeof key !== "string" ||
      key.length < 8 ||
      key.length > 128
    ) {
      return failure(
        400,
        "INVALID_INPUT",
        "プロジェクト名または作成キーが不正です",
      );
    }
    const requestKey = `${id}:${key}`;
    const previous = mock.createRequests.get(requestKey);
    if (previous) {
      if (previous.name !== name)
        return failure(
          409,
          "IDEMPOTENCY_CONFLICT",
          "同じ作成キーで異なる内容は登録できません",
        );
      const found = projectFor(id, previous.projectId);
      if (found) return HttpResponse.json({ project: projectView(found) });
      return failure(409, "IDEMPOTENCY_CONFLICT", "作成キーを変更してください");
    }
    if (listFor(id).length >= MAX_PROJECTS) {
      return failure(409, "PROJECT_LIMIT", "プロジェクトは最大2件です");
    }
    const now = new Date().toISOString();
    const project: MockProject = {
      id: String(mock.nextProject++),
      name,
      version: "1",
      created_at: now,
      updated_at: now,
      source_count: 0,
      clip_count: 0,
    };
    mock.owners.set(project.id, id);
    mock.projects.set(project.id, project);
    mock.createRequests.set(requestKey, { projectId: project.id, name });
    return HttpResponse.json(
      { project: projectView(project) },
      { status: 201 },
    );
  }),

  http.patch("/api/projects/:projectId", async ({ request, params }) => {
    const id = userId(request);
    if (!id) return failure(401, "AUTH_REQUIRED", "ログインが必要です");
    if (!csrfOK(request))
      return failure(403, "CSRF_INVALID", "CSRF確認値が一致しません");
    const projectId = params.projectId;
    if (typeof projectId !== "string")
      return failure(400, "INVALID_INPUT", "IDが不正です");
    const project = projectFor(id, projectId);
    if (!project)
      return failure(404, "NOT_FOUND", "プロジェクトが見つかりません");
    const body = input(await request.json().catch(() => null));
    const name = cleanName(body?.name);
    if (!name || typeof body?.version !== "string")
      return failure(400, "INVALID_INPUT", "更新内容が不正です");
    if (body.version !== project.version)
      return failure(409, "VERSION_CONFLICT", "他の操作で更新されています");
    const nextVersion = Number(project.version) + 1;
    const updated: MockProject = {
      ...project,
      name,
      version: String(nextVersion),
      updated_at: new Date().toISOString(),
    };
    mock.projects.set(projectId, updated);
    return HttpResponse.json({ project: projectView(updated) });
  }),

  //本人のプロジェクトだけを詳細取得できるようにする
  http.get("/api/projects/:projectId", ({ request, params }) => {
    //ログイン中のユーザーIDを取得する
    const id = userId(request);

    if (!id) {
      return failure(401, "AUTH_REQUIRED", "ログインが必要です");
    }

    //URLに指定されたIDが文字列か確認する
    const projectId = params.projectId;

    if (typeof projectId !== "string") {
      return failure(400, "INVALID_INPUT", "IDが不正です");
    }

    const versions = new URL(request.url).searchParams.getAll("export_version");
    const exportVersion = mockStage() >= 5 && versions.length > 0 ? versions[0] : undefined;
    if (
      exportVersion !== undefined &&
      (versions.length !== 1 ||
        !/^[1-9][0-9]{0,18}$/.test(exportVersion) ||
        BigInt(exportVersion) > 9223372036854775807n)
    )
      return failure(400, "INVALID_INPUT", "版番号が不正です");

    //本人が所有するプロジェクトだけを取得する
    const project = projectFor(id, projectId);

    if (!project) {
      return failure(404, "NOT_FOUND", "プロジェクトが見つかりません");
    }

    if (exportVersion !== undefined) {
      const version = exportVersion;
      if (version !== project.version)
        return failure(409, "VERSION_CONFLICT", "保存内容が更新されています");
      const clips = mock.clips.get(projectId) ?? [];
      const ready = clips.every((clip) => {
        const src = mock.sources.get(clip.source_id);
        return (
          src?.projectID === projectId &&
          src.state === "ready" &&
          !src.delete_pending &&
          src.sha256 !== null
        );
      });
      if (clips.length === 0 || !ready)
        return failure(409, "EXPORT_NOT_READY", "書き出せる場面がありません");
    }

    //素材数とクリップ数を最新の状態から計算して返す
    return HttpResponse.json(
      mockStage() >= 4
        ? {
            project: projectView(project),
            sources: [...mock.sources.values()]
              .filter((s) => s.projectID === projectId && !s.delete_pending)
              .map(({ bytes: _bytes, projectID: _projectID, ...rest }) => {
                void _bytes;
                void _projectID;
                return rest;
              }),
            clips: mock.clips.get(projectId) ?? [],
          }
        : { project: projectView(project) },
    );
  }),

  //空のプロジェクト、または削除意思を明示したプロジェクトを削除するAPI
  http.delete("/api/projects/:projectId", async ({ request, params }) => {
    //ログインとBearer Tokenを確認する
    const id = userId(request);
    if (!id) {
      return failure(401, "AUTH_REQUIRED", "ログインが必要です");
    }
    //CSRF Tokenを検証する
    if (!csrfOK(request)) {
      return failure(403, "CSRF_INVALID", "CSRF確認値が一致しません");
    }
    //URLのプロジェクトIDを検証する
    const projectId = params.projectId;
    if (typeof projectId !== "string") {
      return failure(400, "INVALID_INPUT", "IDが不正です");
    }
    //本人が所有するプロジェクトだけを取得する
    const project = projectFor(id, projectId);
    if (!project) {
      return failure(404, "NOT_FOUND", "プロジェクトが見つかりません");
    }
    //リクエストBodyの番号を検証する
    const body = input(await request.json().catch(() => null));
    if (typeof body?.version !== "string" ||
      (body.delete_contents != null && typeof body.delete_contents !== "boolean")) {
      return failure(400, "INVALID_INPUT", "番号が不正です");
    }
    //古い番号による削除を防止する
    if (body.version !== project.version) {
      return failure(409, "VERSION_CONFLICT", "他の操作で更新されています");
    }
    //素材とクリップの最新件数を取得する
    const current = projectView(project);
    if (body.delete_contents !== true && (current.source_count > 0 || current.clip_count > 0)) {
      return failure(
        409,
        "PROJECT_NOT_EMPTY",
        "空のプロジェクトのみ削除できます",
      );
    }
    //条件をすべて満たす場合だけ削除する
    mock.projects.delete(projectId);
    mock.owners.delete(projectId);
    mock.clips.delete(projectId);
    for (const [sourceId, source] of mock.sources) {
      if (source.projectID === projectId) mock.sources.delete(sourceId);
    }
    for (const key of mock.sourceRequests.keys()) {
      if (key.startsWith(`${id}:${projectId}:`)) mock.sourceRequests.delete(key);
    }
    //成功時はレスポンス本文なしの204を返す
    return new HttpResponse(null, { status: 204 });
  }),
];
