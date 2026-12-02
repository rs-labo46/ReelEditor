//@vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupServer } from "msw/node";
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

describe("第4編：動画保存APIモック", () => {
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
