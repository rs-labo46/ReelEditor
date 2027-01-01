//@vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupServer } from "msw/node";
import { Blob as NodeBlob } from "node:buffer";
import { createHash, webcrypto } from "node:crypto";
import type { MediaInfo } from "../src/editor/types";
import type { MockSource } from "../src/mocks/state";

const BASE = "http://localhost/api/projects";
let mock: (typeof import("../src/mocks/state"))["mock"];
let server: ReturnType<typeof setupServer>;

//署名URLの検査を含めたAPIテスト用リクエスト。
function send(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  csrf = true,
): Promise<Response> {
  return fetch(BASE + path, {
    method,
    headers: {
      Authorization: `Bearer ${mock.access}`,
      ...(csrf ? { "X-CSRF-Token": mock.csrf } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
async function create(): Promise<string> {
  const response = await send("POST", "", {
    name: "保存テスト",
    create_key: "project-save-test",
  });
  expect(response.status).toBe(201);
  const json = (await response.json()) as { project: { id: string } };
  return json.project.id;
}
function seed(projectID: string): MockSource {
  const source: MockSource = {
    id: "900",
    projectID,
    original_name: "test.mp4",
    state: "ready",
    size_bytes: 4,
    duration_us: 5_000_000,
    width: 720,
    height: 1280,
    rotation: 0,
    fps_num: 30,
    fps_den: 1,
    sar_num: 1,
    sar_den: 1,
    video_origin_us: 0,
    audio_offset_us: null,
    audio_layout: "",
    has_audio: false,
    sha256: "a".repeat(64),
    failure_code: null,
    delete_pending: false,
    upload_expires_at: null,
    bytes: new ArrayBuffer(4),
  };
  mock.sources.set(source.id, source);
  return source;
}
beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal("location", new URL("http://localhost/"));
  vi.stubGlobal("crypto", crypto);
  const state = await import("../src/mocks/state");
  const projects = await import("../src/mocks/projects");
  const media = await import("../src/mocks/media");
  mock = state.mock;
  mock.active = true;
  mock.deleting = false;
  mock.user = { id: "1", name: "テスト", email: "test@example.com" };
  server = setupServer(...projects.projectHandlers, ...media.mediaHandlers);
  server.listen({ onUnhandledFrame: "error" });
});
afterEach(() => {
  server.close();
  vi.unstubAllGlobals();
});

describe("動画保存APIモック", () => {
  it("保存枠予約は認証されていなければ401", async () => {
    const id = await create();
    mock.active = false;
    const response = await send("POST", `/${id}/sources`, {
      request_key: "source-key-1",
      original_name: "one.mp4",
    });
    expect(response.status).toBe(401);
    expect(mock.sources.size).toBe(0);
  });
  it("保存枠予約でCSRF不正なら403", async () => {
    const id = await create();
    const response = await send(
      "POST",
      `/${id}/sources`,
      { request_key: "source-key-2", original_name: "one.mp4" },
      false,
    );
    expect(response.status).toBe(403);
    expect(mock.sources.size).toBe(0);
  });
  it("保存枠予約の再送は同じIDを返す", async () => {
    const id = await create();
    const body = { request_key: "source-key-3", original_name: "one.mp4" };
    const first = await send("POST", `/${id}/sources`, body);
    expect(first.status).toBe(201);
    const one = (await first.json()) as {
      source: { id: string };
      upload: { method: string };
    };
    const again = await send("POST", `/${id}/sources`, body);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ source: { id: one.source.id } });
    expect(one.upload.method).toBe("PUT");
    expect(mock.sources.size).toBe(1);
  });
  it("署名のないストレージPUTは403", async () => {
    const id = await create();
    const source = seed(id);
    source.state = "reserved";
    const response = await fetch(
      `http://localhost/__local-storage/${source.id}`,
      {
        method: "PUT",
        headers: { "Content-Type": "video/mp4" },
        body: new Blob(["1234"]),
      },
    );
    expect(response.status).toBe(403);
    expect(source.bytes?.byteLength).toBe(4);
  });
  it("版番号と素材の状態が適切なら編集を保存し、古い版は409", async () => {
    const id = await create();
    const source = seed(id);
    const clip = {
      source_id: source.id,
      start_us: 0,
      end_us: 3_000_000,
      crop_x: 5000,
      crop_y: 5000,
    };
    const ok = await send("PUT", `/${id}/edit`, {
      version: "1",
      clips: [clip],
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({
      project: { version: "2" },
      clips: [clip],
    });
    const old = await send("PUT", `/${id}/edit`, { version: "1", clips: [] });
    expect(old.status).toBe(409);
    expect(mock.clips.get(id)).toEqual([clip]);
  });
  it("元動画を使用中なら削除拒否、編集解除後は202", async () => {
    const id = await create();
    const source = seed(id);
    mock.clips.set(id, [
      {
        source_id: source.id,
        start_us: 0,
        end_us: 3_000_000,
        crop_x: 5000,
        crop_y: 5000,
      },
    ]);
    const used = await send("DELETE", `/${id}/sources/${source.id}`, {
      version: "1",
    });
    expect(used.status).toBe(409);
    expect(source.delete_pending).toBe(false);
    mock.clips.set(id, []);
    const response = await send("DELETE", `/${id}/sources/${source.id}`, {
      version: "1",
    });
    expect(response.status).toBe(202);
    expect(source.delete_pending).toBe(true);
  });
});

it("署名URLは別素材・別用途に流用できず、読み込みは認証を要求する", async () => {
  vi.stubGlobal("Blob", NodeBlob);
  const id = await create(); const s = seed(id);
  const link = await send("POST", `/${id}/sources/${s.id}/read-url`);
  expect(link.status).toBe(200);
  const { url } = (await link.json()) as { url: string };
  const response = await fetch(url);
  expect(response.status).toBe(200); expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect((await response.arrayBuffer()).byteLength).toBe(4);
  expect((await fetch(url.replace(`/900?`, `/901?`))).status).toBe(403);
  expect((await fetch(url, { method: "PUT", headers: { "Content-Type": "video/mp4" }, body: new Blob(["test"]) })).status).toBe(403);
  mock.active = false;
  expect((await send("POST", `/${id}/sources/${s.id}/read-url`)).status).toBe(401);
});

it("予約済みの署名URLはMP4のみ受理し、空ファイルと期限切れを拒否する", async () => {
  vi.stubGlobal("Blob", NodeBlob);
  const id = await create();
  const r = await send("POST", `/${id}/sources`, { request_key: "upload-key-1", original_name: "one.mp4" });
  expect(r.status).toBe(201);
  const { source, upload } = (await r.json()) as { source: { id: string }; upload: { url: string } };
  const put = (body: Blob, type: string) => fetch(upload.url, { method: "PUT", headers: { "Content-Type": type }, body });
  expect((await put(new Blob(["1234"]), "text/plain")).status).toBe(415);
  expect((await put(new Blob([]), "video/mp4")).status).toBe(413);
  expect((await put(new Blob(["1234"]), "video/mp4")).status).toBe(200);
  expect(mock.sources.get(source.id)?.bytes?.byteLength).toBe(4);
  expect((await fetch(upload.url)).status).toBe(403);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301_000);
  try { expect((await put(new Blob(["5678"]), "video/mp4")).status).toBe(403); }
  finally { clock.mockRestore(); }
});

it("同一予約キーに異なる動画名を指定しても素材を増やさない", async () => {
  const id = await create();
  const body = { request_key: "same-key-1", original_name: "one.mp4" };
  expect((await send("POST", `/${id}/sources`, body)).status).toBe(201);
  expect((await send("POST", `/${id}/sources`, { ...body, original_name: "two.mp4" })).status).toBe(409);
  expect(mock.sources.size).toBe(1);
});

it.each([{}, { request_key: "short", original_name: "x.mp4" }, { request_key: "a".repeat(129), original_name: "x.mp4" }, { request_key: "valid-key", original_name: 3 }, { request_key: "valid-key", original_name: "" }, { request_key: "valid-key", original_name: "a".repeat(256) + ".mp4" }, { request_key: "valid-key", original_name: "x.mov" }])("不正な素材予約を拒否する: %j", async body => {
  const id = await create(); const r = await send("POST", `/${id}/sources`, body);
  expect(r.status).toBe(400); expect(mock.sources.size).toBe(0); expect(mock.sourceRequests.size).toBe(0);
});
it("存在しないプロジェクトと他人の素材へのアクセスを拒否する", async () => {
  const id = await create(); const s = seed(id);
  mock.user = { id: "2", name: "他人", email: "other@example.com" };
  for (const [method, path, body] of [["POST", `/${id}/sources`, { request_key: "source-key", original_name: "x.mp4" }], ["GET", `/${id}/sources/${s.id}`, undefined], ["POST", `/${id}/sources/${s.id}/complete`, undefined], ["POST", `/${id}/sources/${s.id}/read-url`, undefined], ["PUT", `/${id}/edit`, { version: "1", clips: [] }], ["DELETE", `/${id}/sources/${s.id}`, { version: "1" }]] as const) {
    expect((await send(method, path, body)).status).toBe(404);
  }
  expect(s.delete_pending).toBe(false); expect(mock.projects.get(id)?.version).toBe("1");
});
it("素材の予約枠は3本まで、削除待ちは枠に含めない", async () => {
  const id = await create();
  for (let i = 0; i < 3; i++) expect((await send("POST", `/${id}/sources`, { request_key: `reserve-key-${i}`, original_name: `${i}.mp4` })).status).toBe(201);
  const r = await send("POST", `/${id}/sources`, { request_key: "reserve-key-4", original_name: "4.mp4" });
  expect(r.status).toBe(409); expect(await r.json()).toMatchObject({ code: "SOURCE_LIMIT" });
  mock.sources.get("1")!.delete_pending = true;
  expect((await send("POST", `/${id}/sources`, { request_key: "reserve-key-4", original_name: "4.mp4" })).status).toBe(201);
});
it("予約が消失しているキーを再使用しない", async () => {
  const id = await create(); const body = { request_key: "reserve-key-1", original_name: "x.mp4" };
  expect((await send("POST", `/${id}/sources`, body)).status).toBe(201); mock.sources.clear();
  expect((await send("POST", `/${id}/sources`, body)).status).toBe(409); expect(mock.sources.size).toBe(0);
});
it("検証完了済みの素材を再予約してもアップロードURLは発行しない", async () => {
  const id = await create(); const body = { request_key: "reserve-key-1", original_name: "x.mp4" };
  await send("POST", `/${id}/sources`, body); mock.sources.get("1")!.state = "ready";
  const r = await send("POST", `/${id}/sources`, body); expect(r.status).toBe(200); expect(await r.json()).toMatchObject({ source: { id: "1", state: "ready" }, upload: null });
});
it("実データ未送信の完了通知では検証済みにしない", async () => {
  const id = await create(); await send("POST", `/${id}/sources`, { request_key: "reserve-key-1", original_name: "x.mp4" });
  const r = await send("POST", `/${id}/sources/1/complete`); expect(r.status).toBe(200); expect(await r.json()).toMatchObject({ source: { state: "reserved" } });
  expect(mock.sources.get("1")?.bytes).toBeNull(); expect((await send("POST", `/${id}/sources/1/read-url`)).status).toBe(404);
});
it("読み取り専用の素材APIは内部情報を公開しない", async () => {
  const id = await create(); const s = seed(id);
  const r = await send("GET", `/${id}/sources/${s.id}`); expect(r.status).toBe(200); const data = await r.json() as { source: Record<string, unknown> };
  expect(data.source).toMatchObject({ id: s.id }); expect(data.source).not.toHaveProperty("bytes"); expect(data.source).not.toHaveProperty("projectID");
  expect((await send("GET", `/${id}/sources/missing`)).status).toBe(404);
});
it.each([null, [], 12, { source_id: 9, start_us: 0, end_us: 3000000, crop_x: 5000, crop_y: 5000 }, { source_id: "900", start_us: -1, end_us: 3000000, crop_x: 5000, crop_y: 5000 }, { source_id: "900", start_us: 0, end_us: 3000000.5, crop_x: 5000, crop_y: 5000 }, { source_id: "900", start_us: 0, end_us: 3000000, crop_x: 10001, crop_y: 5000 }, { source_id: "900", start_us: 0, end_us: 3000000, crop_x: 5000, crop_y: 10001 }].map(clip => ({ clip })))("不正なクリップの形式を保存しない: %j", async ({ clip }) => {
  const id = await create(); seed(id); const r = await send("PUT", `/${id}/edit`, { version: "1", clips: [clip] });
  expect(r.status).toBe(400); expect(mock.clips.has(id)).toBe(false); expect(mock.projects.get(id)?.version).toBe("1");
});
it.each(["missing", "other-project", "invalid", "deleted", "no-duration", "reversed", "too-long", "too-short", "under-minimum"])("利用できない素材や切り出し範囲を保存しない: %s", async mode => {
  const id = await create(); const s = seed(id); const clip = { source_id: s.id, start_us: 0, end_us: 3000000, crop_x: 5000, crop_y: 5000 };
  if (mode === "missing") mock.sources.clear();
  if (mode === "other-project") s.projectID = "other";
  if (mode === "invalid") s.state = "invalid";
  if (mode === "deleted") s.delete_pending = true;
  if (mode === "no-duration") s.duration_us = null;
  if (mode === "reversed") clip.start_us = clip.end_us;
  if (mode === "too-long") clip.end_us = 6000000;
  if (mode === "too-short") clip.end_us = 1;
  if (mode === "under-minimum") clip.end_us = 500000;
  const r = await send("PUT", `/${id}/edit`, { version: "1", clips: [clip] }); expect(r.status).toBe(400); expect(mock.clips.has(id)).toBe(false); expect(mock.projects.get(id)?.version).toBe("1");
});
it("素材削除時のCSRFと版番号を検証する", async () => {
  const id = await create(); const s = seed(id); const path = `/${id}/sources/${s.id}`;
  expect((await send("DELETE", path, { version: "1" }, false)).status).toBe(403);
  expect((await send("DELETE", path, { version: 1 })).status).toBe(400);
  expect((await send("DELETE", path, { version: "0" })).status).toBe(409);
  expect(s.delete_pending).toBe(false); expect(s.bytes?.byteLength).toBe(4);
});

it.each([false, true])("実データの検査結果とSHA-256を保存する（音声=%s）", async hasAudio => {
  vi.stubGlobal("crypto", webcrypto);
  const id = await create(); const s = seed(id); s.state = "reserved";
  const data = new Uint8Array([1, 2, 3, 4]); s.bytes = data.buffer;
  const info: MediaInfo = { durationUs: 2000000, width: 720, height: 1280, rotation: 0, hasAudio, sizeBytes: 4, fpsNum: 30, fpsDen: 1, videoOriginUs: 0, audioOffsetUs: hasAudio ? 0 : null, audioLayout: hasAudio ? "stereo" : "", videoCodec: "h264", audioCodec: hasAudio ? "aac" : null, sampleAspectRatio: { num: 1, den: 1 } };
  const probe = vi.fn(async () => info);
  vi.doMock("../src/media/probe", () => ({ probeLocalFile: probe }));
  try {
    const r = await send("POST", `/${id}/sources/${s.id}/complete`);
    expect(r.status).toBe(200); expect(await r.json()).toMatchObject({ source: { state: "ready", size_bytes: 4, duration_us: 2000000, has_audio: hasAudio, audio_layout: info.audioLayout, sha256: createHash("sha256").update(data).digest("hex") } });
    expect(probe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: "test.mp4", size: 4, type: "video/mp4" }), expect.any(AbortSignal));
    expect(s.state).toBe("ready");
    expect((await send("POST", `/${id}/sources/${s.id}/complete`)).status).toBe(200); expect(probe).toHaveBeenCalledOnce();
  } finally { vi.doUnmock("../src/media/probe"); }
});
it("デコード検査に失敗した実データは破棄する", async () => {
  const id = await create(); const s = seed(id); s.state = "reserved";
  const probe = vi.fn().mockRejectedValue(new Error("decode failed"));
  vi.doMock("../src/media/probe", () => ({ probeLocalFile: probe }));
  try {
    const r = await send("POST", `/${id}/sources/${s.id}/complete`); expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ source: { state: "invalid", failure_code: "MEDIA_INVALID" } });
    expect(s.bytes).toBeNull(); expect(probe).toHaveBeenCalledOnce();
    expect((await send("POST", `/${id}/sources/${s.id}/read-url`)).status).toBe(404);
  } finally { vi.doUnmock("../src/media/probe"); }
});

it.each(["GET", "POST", "PUT", "DELETE"] as const)("セッション失効後の素材操作を拒否する: %s", async method => {
  const id = await create(); const s = seed(id); mock.active = false;
  const path = method === "PUT" ? `/${id}/edit` : `/${id}/sources/${s.id}${method === "POST" ? "/complete" : ""}`;
  const r = await send(method, path, method === "GET" || method === "POST" ? undefined : { version: "1", clips: [] });
  expect(r.status).toBe(401); expect(s.delete_pending).toBe(false); expect(s.bytes?.byteLength).toBe(4); expect(mock.projects.get(id)?.version).toBe("1");
});
it("読み取りリンクを発行した後に素材が削除待ちになれば取得できない", async () => {
  const id = await create(); const s = seed(id);
  const link = await send("POST", `/${id}/sources/${s.id}/read-url`); expect(link.status).toBe(200);
  const { url } = await link.json() as { url: string };
  expect((await send("DELETE", `/${id}/sources/${s.id}`, { version: "1" })).status).toBe(202);
  expect((await fetch(url)).status).toBe(403); expect(s.bytes).toBeNull();
});
it.each(["complete", "read-url"])("CSRFのない%sは処理しない", async action => {
  const id = await create(); const s = seed(id);
  expect((await send("POST", `/${id}/sources/${s.id}/${action}`, undefined, false)).status).toBe(403);
  expect(s.state).toBe("ready"); expect(s.bytes?.byteLength).toBe(4);
});

it.each([
  { method: "POST", path: "/sources" },
  { method: "PUT", path: "/edit" },
  { method: "DELETE", path: "/sources/900" },
] as const)("壊れたJSONを受け取っても素材・編集・版番号を変更しない: $method $path", async ({ method, path }) => {
  const id = await create();
  const source = seed(id);
  const r = await fetch(`${BASE}/${id}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${mock.access}`,
      "X-CSRF-Token": mock.csrf,
      "Content-Type": "application/json",
    },
    body: '{"version":',
  });
  expect(r.status).toBe(400);
  expect(await r.json()).toMatchObject({ code: "INVALID_INPUT" });
  expect(mock.sources.size).toBe(1);
  expect(source.delete_pending).toBe(false);
  expect(source.bytes?.byteLength).toBe(4);
  expect(mock.projects.get(id)?.version).toBe("1");
  expect(mock.clips.has(id)).toBe(false);
});

it("CSRF確認なしの編集保存では版番号とクリップを変更しない", async () => {
  const id = await create();
  const source = seed(id);
  const clip = { source_id: source.id, start_us: 0, end_us: 2_000_000, crop_x: 5000, crop_y: 5000 };
  const r = await send("PUT", `/${id}/edit`, { version: "1", clips: [clip] }, false);
  expect(r.status).toBe(403);
  expect(await r.json()).toMatchObject({ code: "CSRF_INVALID" });
  expect(mock.projects.get(id)?.version).toBe("1");
  expect(mock.clips.has(id)).toBe(false);
});

it("一括削除後は予約キーと発行済みアップロードURLを再利用できない", async () => {
  const id = await create();
  const body = { request_key: "delete-reserve-1", original_name: "one.mp4" };
  const r = await send("POST", `/${id}/sources`, body);
  expect(r.status).toBe(201);
  const reserved = await r.json() as { source: { id: string }; upload: { url: string } };
  expect(mock.sourceRequests.size).toBe(1);
  expect((await send("DELETE", `/${id}`, { version: "1", delete_contents: true })).status).toBe(204);
  expect(mock.sourceRequests.size).toBe(0);
  expect(mock.sources.has(reserved.source.id)).toBe(false);
  expect((await send("POST", `/${id}/sources`, body)).status).toBe(404);
  expect((await fetch(reserved.upload.url, { method: "PUT", headers: { "Content-Type": "video/mp4" }, body: new Blob(["1234"]) })).status).toBe(403);
});

it("同じプロジェクトの保存済み素材を容量集計に含め、削除待ちと他プロジェクトを除外する", async () => {
  const id = await create();
  const r = await send("POST", `/${id}/sources`, { request_key: "capacity-include-1", original_name: "one.mp4" });
  expect(r.status).toBe(201);
  const { source, upload } = await r.json() as { source: { id: string }; upload: { url: string } };
  const existing = seed(id);
  existing.size_bytes = 25_000_000;
  mock.sources.set("901", { ...existing, id: "901", size_bytes: null, state: "reserved" });
  mock.sources.set("902", { ...existing, id: "902", delete_pending: true, size_bytes: 75_000_000 });
  mock.sources.set("903", { ...existing, id: "903", projectID: "other", size_bytes: 75_000_000 });
  const put = () => fetch(upload.url, { method: "PUT", headers: { "Content-Type": "video/mp4" }, body: new Blob(["1234"]) });
  expect((await put()).status).toBe(200);
  expect(mock.sources.get(source.id)?.bytes?.byteLength).toBe(4);
  // 不整合な容量メタデータが残っていても追加アップロードで上限を超えない。
  existing.size_bytes = 75_000_000;
  const refused = await put();
  expect(refused.status).toBe(413);
  expect(await refused.json()).toMatchObject({ code: "STORAGE_LIMIT" });
  expect(mock.sources.get(source.id)?.bytes?.byteLength).toBe(4);
});

it("一括削除は別プロジェクトの予約キーと動画を消さない", async () => {
  const first = await create();
  const created = await send("POST", "", { name: "別動画", create_key: "project-save-test-2" });
  expect(created.status).toBe(201);
  const second = (await created.json() as { project: { id: string } }).project.id;
  const body = { request_key: "reserve-shared-name", original_name: "one.mp4" };
  const a = await send("POST", `/${first}/sources`, body);
  const b = await send("POST", `/${second}/sources`, body);
  expect(a.status).toBe(201); expect(b.status).toBe(201);
  const reserved = await b.json() as { source: { id: string }; upload: { url: string } };
  expect((await send("DELETE", `/${first}`, { version: "1", delete_contents: true })).status).toBe(204);
  expect(mock.sourceRequests.size).toBe(1);
  expect(mock.sources.has(reserved.source.id)).toBe(true);
  const replay = await send("POST", `/${second}/sources`, body);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toMatchObject({ source: { id: reserved.source.id } });
  expect((await fetch(reserved.upload.url, { method: "PUT", headers: { "Content-Type": "video/mp4" }, body: new Blob(["1234"]) })).status).toBe(200);
});
