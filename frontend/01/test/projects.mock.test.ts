import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupServer } from "msw/node";
import type { MockSource } from "../src/mocks/state";

//MSWの内部状態も含め、各テストを独立した状態で実行する。
//projectHandlers内のowners/createRequestsは非公開のMapなので、再importで初期化する。
const BASE = "http://localhost/api/projects";

type MockState = (typeof import("../src/mocks/state"))["mock"];
let mock: MockState;
let server: ReturnType<typeof setupServer>;

//認証とCSRFヘッダーを組み立ててAPIを送信する。
function send(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path = "",
  body?: unknown,
  options: { auth?: boolean; csrf?: boolean } = {},
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (options.auth !== false) headers.Authorization = `Bearer ${mock.access}`;
  if (options.csrf !== false) headers["X-CSRF-Token"] = mock.csrf;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  return fetch(`${BASE}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

//作成APIのレスポンスからプロジェクトIDと版番号を取り出す。
async function create(
  name: string,
  key: string,
): Promise<{ id: string; version: string }> {
  const response = await send("POST", "", { name, create_key: key });
  expect(response.status).toBe(201);
  const data = (await response.json()) as {
    project: { id: string; version: string };
  };
  return data.project;
}

//本番コードは変更せず、ハンドラーを新しく読み込んで状態を分離する。
beforeEach(async () => {
  vi.resetModules();
  //MSW v3ではNode環境の相対パスを解決するために基準URLが必要。
  vi.stubGlobal("location", new URL("http://localhost/"));
  const state = await import("../src/mocks/state");
  const handlers = await import("../src/mocks/projects");
  mock = state.mock;
  mock.user = { id: "1", name: "テスト利用者", email: "test@example.com" };
  mock.active = true;
  mock.deleting = false;
  server = setupServer(...handlers.projectHandlers);
  server.listen({ onUnhandledFrame: "error" });
});

afterEach(() => {
  server.close();
  vi.unstubAllGlobals();
});

describe("プロジェクトAPIモック", () => {
  it("本人の一覧は初期状態で0件、上限は2件", async () => {
    const response = await send("GET");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      projects: [],
      used_slots: 0,
      deleting_count: 0,
      limit: 2,
    });
  });

  it("新規作成201→一覧200→本人の詳細200", async () => {
    const p = await create("旅行リール", "key-new-project-1");
    expect(p.version).toBe("1");
    const list = await send("GET");
    expect(await list.json()).toMatchObject({
      used_slots: 1,
      projects: [
        { id: p.id, name: "旅行リール", source_count: 0, clip_count: 0 },
      ],
    });
    const detail = await send("GET", `/${p.id}`);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({
      project: { id: p.id, name: "旅行リール" },
    });
  });

  it("3件目の作成は409 PROJECT_LIMIT", async () => {
    await create("動画1", "key-project-limit-1");
    await create("動画2", "key-project-limit-2");
    const response = await send("POST", "", {
      name: "動画3",
      create_key: "key-project-limit-3",
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "PROJECT_LIMIT" });
    expect(mock.projects.size).toBe(2);
  });

  it("同じ作成キー・同じ名前の再送は200で二重作成しない", async () => {
    const created = await create("再送動画", "key-idempotent-1");
    const response = await send("POST", "", {
      name: "再送動画",
      create_key: "key-idempotent-1",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      project: { id: created.id },
    });
    expect(mock.projects.size).toBe(1);
  });

  it("同じ作成キーで異なる内容は409", async () => {
    await create("元の名前", "key-idempotent-conflict");
    const response = await send("POST", "", {
      name: "別の名前",
      create_key: "key-idempotent-conflict",
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
    });
  });

  it("正しい版番号で名前変更でき、版番号が増える", async () => {
    const p = await create("変更前", "key-rename-success");
    const response = await send("PATCH", `/${p.id}`, {
      name: "変更後",
      version: p.version,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      project: { name: "変更後", version: "2" },
    });
    const detail = await send("GET", `/${p.id}`);
    expect(await detail.json()).toMatchObject({
      project: { name: "変更後", version: "2" },
    });
  });

  it("古い版番号の名前変更は409 VERSION_CONFLICT", async () => {
    const p = await create("変更前", "key-rename-conflict");
    const response = await send("PATCH", `/${p.id}`, {
      name: "失敗",
      version: "0",
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "VERSION_CONFLICT" });
    expect(mock.projects.get(p.id)?.name).toBe("変更前");
  });

  it("空のプロジェクトを削除すると204になり一覧から消える", async () => {
    const p = await create("削除対象", "key-delete-empty");
    const response = await send("DELETE", `/${p.id}`, { version: p.version });
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(mock.projects.has(p.id)).toBe(false);
    expect((await send("GET", `/${p.id}`)).status).toBe(404);
  });

  it("クリップがあるプロジェクトは409 PROJECT_NOT_EMPTY", async () => {
    const p = await create("クリップあり", "key-delete-with-clip");
    mock.clips.set(p.id, [
      {
        source_id: "source-1",
        start_us: 0,
        end_us: 1_000_000,
        crop_x: 5000,
        crop_y: 5000,
      },
    ]);
    const response = await send("DELETE", `/${p.id}`, { version: p.version });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "PROJECT_NOT_EMPTY" });
    expect(mock.projects.has(p.id)).toBe(true);
  });

  it("素材があるプロジェクトは409 PROJECT_NOT_EMPTY", async () => {
    const p = await create("素材あり", "key-delete-with-source");
    const source: MockSource = {
      id: "source-1",
      projectID: p.id,
      original_name: "video.mp4",
      state: "ready",
      size_bytes: 1000,
      duration_us: 1_000_000,
      width: 720,
      height: 1280,
      rotation: 0,
      fps_num: 30,
      fps_den: 1,
      sar_num: 1,
      sar_den: 1,
      video_origin_us: 0,
      audio_offset_us: null,
      audio_layout: null,
      has_audio: false,
      sha256: null,
      failure_code: null,
      delete_pending: false,
      upload_expires_at: null,
      bytes: null,
    };
    mock.sources.set(source.id, source);
    const response = await send("DELETE", `/${p.id}`, { version: p.version });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "PROJECT_NOT_EMPTY" });
    expect(mock.projects.has(p.id)).toBe(true);
    mock.clips.set(p.id, [{ source_id: source.id, start_us: 0, end_us: 1000000, crop_x: 5000, crop_y: 5000 }]);
    const other = await create("別の動画", "key-delete-keep");
    mock.sources.set("source-2", { ...source, id: "source-2", projectID: other.id });
    mock.sources.set("source-3", { ...source, id: "source-3", delete_pending: true });
    const deleted = await send("DELETE", `/${p.id}`, { version: p.version, delete_contents: true });
    expect(deleted.status).toBe(204);
    expect(mock.sources.has(source.id)).toBe(false);
    expect(mock.sources.has("source-3")).toBe(false);
    expect(mock.sources.has("source-2")).toBe(true);
    expect(mock.clips.has(p.id)).toBe(false);
    expect(mock.projects.has(p.id)).toBe(false);
    expect(mock.projects.has(other.id)).toBe(true);
  });

  it("未ログインは401を返す", async () => {
    const response = await send("GET", "", undefined, { auth: false });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "AUTH_REQUIRED" });
  });

  it("不正なBearer Tokenは401を返す", async () => {
    const response = await fetch(BASE, {
      headers: { Authorization: "Bearer invalid" },
    });
    expect(response.status).toBe(401);
  });

  it("CSRF不正の作成は403でデータを追加しない", async () => {
    const response = await send(
      "POST",
      "",
      { name: "失敗", create_key: "key-csrf-error" },
      { csrf: false },
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "CSRF_INVALID" });
    expect(mock.projects.size).toBe(0);
  });

  it("所有者でない利用者の詳細は404", async () => {
    const p = await create("本人の動画", "key-owner-check");
    mock.user = { id: "2", name: "他の利用者", email: "other@example.com" };
    const response = await send("GET", `/${p.id}`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  it("不正なプロジェクト名は400で登録されない", async () => {
    for (const name of ["", "  ", "あ".repeat(51)]) {
      const response = await send("POST", "", {
        name,
        create_key: "key-invalid-name",
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "INVALID_INPUT" });
    }
    expect(mock.projects.size).toBe(0);
  });

  it("削除時の版番号が古い場合は409で削除されない", async () => {
    const p = await create("削除対象", "key-delete-version");
    const response = await send("DELETE", `/${p.id}`, { version: "0" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "VERSION_CONFLICT" });
    expect(mock.projects.has(p.id)).toBe(true);
  });
});

it.each(["POST", "PATCH", "DELETE"] as const)("未認証の更新は拒否する: %s", async method => {
  const p = await create("本人", "key-auth-mutation");
  const r = await send(method, method === "POST" ? "" : `/${p.id}`, { name: "変更", version: "1", create_key: "second-key" }, { auth: false });
  expect(r.status).toBe(401); expect(mock.projects.get(p.id)?.name).toBe("本人"); expect(mock.projects.size).toBe(1);
});
it.each(["PATCH", "DELETE"] as const)("CSRFのない変更を拒否する: %s", async method => {
  const p = await create("本人", "key-csrf-mutation");
  const r = await send(method, `/${p.id}`, { name: "変更", version: "1" }, { csrf: false });
  expect(r.status).toBe(403); expect(mock.projects.get(p.id)?.name).toBe("本人");
});
it.each(["PATCH", "DELETE"] as const)("他人の変更・削除を拒否する: %s", async method => {
  const p = await create("本人", "key-owner-mutation");
  mock.user = { id: "2", name: "他人", email: "other@example.com" };
  const r = await send(method, `/${p.id}`, { name: "変更", version: "1" });
  expect(r.status).toBe(404); expect(mock.projects.get(p.id)?.name).toBe("本人");
  expect(await (await send("GET")).json()).toMatchObject({ projects: [], used_slots: 0 });
});
it.each([{}, { name: 123, create_key: "valid-key" }, { name: "a", create_key: 1 }, { name: "a", create_key: "short" }, { name: "a", create_key: "a".repeat(129) }])("型や長さの不正な作成リクエストを拒否する: %j", async body => {
  const r = await send("POST", "", body); expect(r.status).toBe(400); expect(mock.projects.size).toBe(0); expect(mock.createRequests.size).toBe(0);
});
it("削除済みの作成キーで再登録できない", async () => {
  const p = await create("削除", "key-deleted-project");
  expect((await send("DELETE", `/${p.id}`, { version: p.version })).status).toBe(204);
  const r = await send("POST", "", { name: "削除", create_key: "key-deleted-project" });
  expect(r.status).toBe(409); expect(await r.json()).toMatchObject({ code: "IDEMPOTENCY_CONFLICT" }); expect(mock.projects.size).toBe(0);
});
it("更新・削除の不正な版番号を拒否する", async () => {
  const p = await create("元の名前", "key-invalid-version");
  for (const method of ["PATCH", "DELETE"] as const) {
    expect((await send(method, `/${p.id}`, { name: "新しい名前", version: 1 })).status).toBe(400);
  }
  expect((await send("PATCH", `/${p.id}`, { name: "", version: "1" })).status).toBe(400);
  expect(mock.projects.get(p.id)).toMatchObject({ name: "元の名前", version: "1" });
});
it("第4編の詳細は削除待ち素材と内部のバイナリを返さない", async () => {
  vi.stubEnv("VITE_MOCK_STAGE", "4");
  try {
    const p = await create("素材", "key-detail-media");
    const s: MockSource = { id: "11", projectID: p.id, original_name: "a.mp4", state: "ready", size_bytes: 4, duration_us: 3000000, width: 720, height: 1280, rotation: 0, fps_num: 30, fps_den: 1, sar_num: 1, sar_den: 1, video_origin_us: 0, audio_offset_us: null, audio_layout: "", has_audio: false, sha256: "a".repeat(64), failure_code: null, delete_pending: false, upload_expires_at: null, bytes: new ArrayBuffer(4) };
    mock.sources.set(s.id, s); mock.sources.set("12", { ...s, id: "12", delete_pending: true }); mock.sources.set("13", { ...s, id: "13", projectID: "other" });
    const r = await send("GET", `/${p.id}`); expect(r.status).toBe(200);
    const data = await r.json() as { project: { source_count: number }; sources: Record<string, unknown>[]; clips: unknown[] };
    expect(data.project.source_count).toBe(1); expect(data.sources).toHaveLength(1); expect(data.sources[0]).toMatchObject({ id: "11" }); expect(data.sources[0]).not.toHaveProperty("bytes"); expect(data.sources[0]).not.toHaveProperty("projectID"); expect(data.clips).toEqual([]);
  } finally { vi.unstubAllEnvs(); }
});
it("クリップが残っているプロジェクトを削除しない", async () => {
  const p = await create("編集あり", "key-clip-delete");
  mock.clips.set(p.id, [{ source_id: "1", start_us: 0, end_us: 1000000, crop_x: 5000, crop_y: 5000 }]);
  const r = await send("DELETE", `/${p.id}`, { version: p.version }); expect(r.status).toBe(409); expect(await r.json()).toMatchObject({ code: "PROJECT_NOT_EMPTY" }); expect(mock.projects.has(p.id)).toBe(true);
});

it.each(["POST", "PATCH", "DELETE"] as const)("壊れたJSONの%sは更新を実行しない", async method => {
  const p = await create("本人", "key-invalid-json");
  const r = await fetch(BASE + (method === "POST" ? "" : `/${p.id}`), { method, headers: { Authorization: `Bearer ${mock.access}`, "X-CSRF-Token": mock.csrf, "Content-Type": "application/json" }, body: "{" });
  expect(r.status).toBe(400); expect(mock.projects.get(p.id)).toMatchObject({ name: "本人", version: "1" }); expect(mock.projects.size).toBe(1);
});

it("プロジェクト詳細は認証ヘッダーがなければ返さない", async () => {
  const p = await create("非公開の編集", "round6-private-project");
  const response = await send("GET", `/${p.id}`, undefined, { auth: false });
  expect(response.status).toBe(401);
  expect(await response.json()).not.toHaveProperty("project");
  expect(mock.projects.get(p.id)?.name).toBe("非公開の編集");
});

it("第3編の詳細応答には保存機能の素材とクリップを含めない", async () => {
  vi.stubEnv("VITE_MOCK_STAGE", "3");
  try {
    const p = await create("第3編", "round6-stage3-detail");
    const response = await send("GET", `/${p.id}`);
    expect(response.status).toBe(200);
    const data: unknown = await response.json();
    expect(data).toMatchObject({ project: { id: p.id, name: "第3編" } });
    expect(data).not.toHaveProperty("sources"); expect(data).not.toHaveProperty("clips");
  } finally { vi.unstubAllEnvs(); }
});

it("第5編の書き出し確認は保存版と使用中の素材を照合する", async () => {
  vi.stubEnv("VITE_MOCK_STAGE", "5");
  try {
    const p = await create("書き出し", "key-check-export");
    const path = "/" + p.id + "?export_version=";
    expect((await send("GET", path + "0")).status).toBe(400);
    expect((await send("GET", path + "1&export_version=1")).status).toBe(400);
    expect((await send("GET", path + "9223372036854775808")).status).toBe(400);
    expect((await send("GET", path + "2")).status).toBe(409);
    expect((await send("GET", path + "1")).status).toBe(409);
    mock.clips.set(p.id, [{ source_id: "11", start_us: 0, end_us: 1000000, crop_x: 5000, crop_y: 5000 }]);
    expect((await send("GET", path + "1")).status).toBe(409);
    const s: MockSource = { id: "11", projectID: p.id, original_name: "a.mp4", state: "ready", size_bytes: 4, duration_us: 3000000, width: 720, height: 1280, rotation: 0, fps_num: 30, fps_den: 1, sar_num: 1, sar_den: 1, video_origin_us: 0, audio_offset_us: null, audio_layout: "", has_audio: false, sha256: "a".repeat(64), failure_code: null, delete_pending: false, upload_expires_at: null, bytes: new ArrayBuffer(4) };
    mock.sources.set(s.id, s);
    expect((await send("GET", path + "1")).status).toBe(200);
    expect((await send("GET", path + "1", undefined, { auth: false })).status).toBe(401);
    mock.sources.set(s.id, { ...s, sha256: null });
    expect((await send("GET", path + "1")).status).toBe(409);
    mock.sources.set(s.id, { ...s, delete_pending: true });
    expect((await send("GET", path + "1")).status).toBe(409);
  } finally {
    vi.unstubAllEnvs();
  }
});
