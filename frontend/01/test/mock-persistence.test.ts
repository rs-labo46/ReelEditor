import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setupServer } from "msw/node";
import type { MockSource } from "../src/mocks/state";

// IndexedDBのイベント境界を代替する。コミット前に成功を返さないことと、
// 障害時に永続データを破壊しないことを実際のMSWハンドラー経由で確認する。
function storage() {
  let saved: unknown;
  let opened = false;
  let openFailure: "error" | "blocked" | null = null;
  let readFailure: Error | null | undefined;
  let writeFailure: Error | null | undefined;
  const close = vi.fn();
  const createObjectStore = vi.fn();
  const writes = vi.fn();
  const db = {
    close, createObjectStore,
    onversionchange: null as (() => void) | null,
    transaction: (store: string, mode: string) => {
      expect(store).toBe("snapshots");
      const tx = {
        error: null as Error | null,
        oncomplete: null as (() => void) | null,
        onabort: null as (() => void) | null,
        objectStore: (name: string) => {
          expect(name).toBe("snapshots");
          return {
            get: (key: string) => {
              expect(mode).toBe("readonly"); expect(key).toBe("state");
              const req = { result: structuredClone(saved) };
              queueMicrotask(() => {
                if (readFailure !== undefined) {
                  tx.error = readFailure; readFailure = undefined; tx.onabort?.();
                } else tx.oncomplete?.();
              });
              return req;
            },
            put: (value: unknown, key: string) => {
              expect(mode).toBe("readwrite"); expect(key).toBe("state");
              const copy = structuredClone(value);
              queueMicrotask(() => {
                if (writeFailure !== undefined) {
                  tx.error = writeFailure; writeFailure = undefined; tx.onabort?.();
                } else { saved = copy; writes(); tx.oncomplete?.(); }
              });
            },
          };
        },
      };
      return tx;
    },
  };
  const open = vi.fn((name: string, version: number) => {
    expect(name).toBe("reeleditor-msw-v1"); expect(version).toBe(1);
    const req = {
      result: db, error: new Error("open failed"),
      onupgradeneeded: null as (() => void) | null,
      onsuccess: null as (() => void) | null,
      onerror: null as (() => void) | null,
      onblocked: null as (() => void) | null,
    };
    queueMicrotask(() => {
      if (openFailure === "error") { req.onerror?.(); return; }
      if (openFailure === "blocked") { req.onblocked?.(); return; }
      if (!opened) { opened = true; req.onupgradeneeded?.(); }
      req.onsuccess?.();
    });
    return req;
  });
  return {
    db, open, writes,
    get: () => structuredClone(saved),
    set: (value: unknown) => { saved = structuredClone(value); },
    failOpen: (value: typeof openFailure) => { openFailure = value; },
    failRead: (value: Error | null) => { readFailure = value; },
    failWrite: (value: Error | null) => { writeFailure = value; },
  };
}

type Mock = (typeof import("../src/mocks/state"))["mock"];
let mock: Mock;
let db: ReturnType<typeof storage>;
let start: typeof import("../src/mocks/persistence")["startMockPersistence"];
let server: ReturnType<typeof setupServer> | undefined;
let session: Map<string, string>;
const base = "http://localhost";
const key = "reeleditor-mock-user";
const user = { id: "1", name: "デモ利用者", email: "demo@example.com" };

beforeEach(async () => {
  vi.resetModules();
  db = storage(); session = new Map();
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => session.get(k) ?? null,
    setItem: (k: string, v: string) => session.set(k, v),
    removeItem: (k: string) => session.delete(k),
  });
  vi.stubGlobal("indexedDB", { open: db.open });
  // 実装が全読み書きを同じ排他ロックで囲むことも確認する。
  let tail: Promise<unknown> = Promise.resolve();
  vi.stubGlobal("navigator", { locks: { request: <T>(name: string, cb: () => Promise<T>) => {
    expect(name).toBe("reeleditor-msw-storage-v1");
    const next = tail.then(cb); tail = next.catch(() => undefined); return next;
  } } });
  vi.stubGlobal("location", new URL(base));
  vi.stubEnv("VITE_MOCK_STAGE", "4");
  ({ mock } = await import("../src/mocks/state"));
  ({ startMockPersistence: start } = await import("../src/mocks/persistence"));
  mock.user = user; mock.active = true; session.set(key, JSON.stringify(user));
  const { projectHandlers } = await import("../src/mocks/projects");
  const { mockHttp } = await import("../src/mocks/persistence");
  server = setupServer(...projectHandlers,
    mockHttp.postRead("/test/read", () => Response.json({ ok: true })),
    mockHttp.put("/test/update", () => { mock.nextUser++; return Response.json({ ok: true }); }),
    mockHttp.post("/test/fail", () => { mock.nextUser++; mock.active = false; throw new Error("resolver failed"); }),
  );
  server.listen({ onUnhandledFrame: "error" });
});
afterEach(() => { server?.close(); server = undefined; vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
function request(method = "GET", path = "/api/projects", body?: unknown) {
  return fetch(base + path, { method, headers: { Authorization: `Bearer ${mock.access}`, "X-CSRF-Token": mock.csrf, "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
function record(): Record<string, unknown> { return db.get() as Record<string, unknown>; }
function source(id: string, state: MockSource["state"], expires: string | null): MockSource {
  return { id, projectID: "1", original_name: "x.mp4", state, size_bytes: null, duration_us: null, width: null, height: null, rotation: null, fps_num: null, fps_den: null, sar_num: null, sar_den: null, video_origin_us: null, audio_offset_us: null, audio_layout: null, has_audio: null, sha256: null, failure_code: null, delete_pending: false, upload_expires_at: expires, bytes: new ArrayBuffer(4) };
}
it("初回起動はDBを作成し、認証情報を永続化しない", async () => {
  await start();
  expect(db.db.createObjectStore).toHaveBeenCalledWith("snapshots");
  expect(record()).toMatchObject({ schema: 1, nextUser: 2, projects: new Map() });
  for (const name of ["user", "active", "access", "csrf", "deleting"]) expect(record()).not.toHaveProperty(name);
  expect(session.get(key)).toBe(JSON.stringify(user));
  db.db.onversionchange?.(); expect(db.db.close).toHaveBeenCalledOnce();
});
it("保存済み状態を復元し、期限切れ予約だけを解放する", async () => {
  const past = new Date(Date.now() - 60_000).toISOString();
  const future = new Date(Date.now() + 600_000).toISOString();
  for (const s of [source("1", "reserved", past), source("2", "validating", past), source("3", "ready", past), source("4", "reserved", future), source("5", "reserved", null)]) mock.sources.set(s.id, s);
  await start(); // 初回はスナップショットを保存する
  mock.sources.clear();
  await start();
  for (const id of ["1", "2"]) expect(mock.sources.get(id)).toMatchObject({ state: "expired", delete_pending: true, bytes: null });
  for (const id of ["3", "4", "5"]) expect(mock.sources.get(id)?.delete_pending).toBe(false);
  expect((record().sources as Map<string, MockSource>).get("1")?.bytes).toBeNull();
  expect(db.writes).toHaveBeenCalledTimes(2);
  await start(); expect(db.writes).toHaveBeenCalledTimes(2);
});
it.each(["missing", "deleting", "different-id"])("古いセッションを復元しない: %s", async (reason) => {
  await start(); const state = record();
  const accounts = state.accounts as Mock["accounts"];
  if (reason === "missing") accounts.delete(user.email);
  else if (reason === "deleting") accounts.set(user.email, { user, credential: { kind: "demo" }, deleting: true });
  else accounts.set(user.email, { user: { ...user, id: "9" }, credential: { kind: "demo" } });
  db.set(state); await start(); expect(mock.user).toBeNull(); expect(mock.active).toBe(false); expect(session.has(key)).toBe(false);
});
it.each(["schema", "accounts", "projects", "owners", "createRequests", "sourceRequests", "sources", "clips", "nextUser", "nextProject", "nextSource"])("破損スナップショットを上書きしない: %s", async (field) => {
  await start(); const state = record(); state[field] = null; db.set(state);
  await expect(start()).rejects.toThrow("形式が不正");
  expect(db.get()).toEqual(state); expect(db.writes).toHaveBeenCalledOnce(); expect(db.db.close).toHaveBeenCalledOnce();
});
it.each([null, 42])("オブジェクトではないDB内容を拒否する: %s", async (value) => {
  db.set(value); await expect(start()).rejects.toThrow("形式が不正"); expect(db.get()).toBe(value); expect(db.writes).not.toHaveBeenCalled();
});
it.each(["locks", "indexedDB"])("必須ブラウザAPIがないと起動しない: %s", async (api) => {
  if (api === "locks") vi.stubGlobal("navigator", {}); else vi.stubGlobal("indexedDB", undefined);
  await expect(start()).rejects.toThrow("対応するブラウザ"); expect(db.open).not.toHaveBeenCalled();
});
it.each(["error", "blocked"] as const)("DB接続失敗を通知する: %s", async (mode) => {
  db.failOpen(mode); await expect(start()).rejects.toThrow(mode === "error" ? "open failed" : "別タブ"); expect(db.writes).not.toHaveBeenCalled();
});
it.each(["read", "write"] as const)("初期化のトランザクション中断はDBを閉じる: %s", async (mode) => {
  if (mode === "read") db.failRead(null); else db.failWrite(null);
  await expect(start()).rejects.toThrow(mode === "read" ? "読み込めません" : "保存できません"); expect(db.db.close).toHaveBeenCalledOnce(); expect(db.writes).not.toHaveBeenCalled();
});
it("更新を確定してから応答し、別タブの変更を次の要求で取り込む", async () => {
  await start();
  const r = await request("POST", "/api/projects", { name: "保存", create_key: "persist-project-1" });
  expect(r.status).toBe(201); expect((record().projects as Map<string, unknown>).size).toBe(1);
  const state = record(); state.nextUser = 99; db.set(state);
  expect((await request()).status).toBe(200); expect(mock.nextUser).toBe(99);
  expect((await request("POST", "/test/read")).status).toBe(200); expect(db.writes).toHaveBeenCalledTimes(2);
  expect((await request("PUT", "/test/update")).status).toBe(200); expect(record().nextUser).toBe(100);
  expect((await request("POST", "/api/projects", { name: "", create_key: "invalid-key" })).status).toBe(400); expect(db.writes).toHaveBeenCalledTimes(3);
});
it("書き込み失敗時は503を返し、メモリの更新を取り消す", async () => {
  await start(); const log = vi.spyOn(console, "error").mockImplementation(() => {});
  db.failWrite(new Error("disk full"));
  const r = await request("POST", "/api/projects", { name: "保存失敗", create_key: "persist-project-2" });
  expect(r.status).toBe(503); expect(await r.json()).toMatchObject({ code: "MOCK_STORAGE_FAILED" });
  expect(mock.projects.size).toBe(0); expect(mock.nextProject).toBe(1); expect(mock.active).toBe(true); expect(session.get(key)).toBe(JSON.stringify(user)); expect((record().projects as Map<string, unknown>).size).toBe(0); expect(log).toHaveBeenCalled();
});
it("ハンドラーの例外時にセッションと永続状態を復元する", async () => {
  await start(); vi.spyOn(console, "error").mockImplementation(() => {});
  const r = await request("POST", "/test/fail"); expect(r.status).toBe(503); expect(mock.active).toBe(true); expect(mock.nextUser).toBe(2); expect(session.get(key)).toBe(JSON.stringify(user));
});
it.each(["missing", "abort"])("読み込み障害では更新を実行しない: %s", async (mode) => {
  await start(); vi.spyOn(console, "error").mockImplementation(() => {});
  if (mode === "missing") db.set(undefined); else db.failRead(new Error("read failed"));
  const r = await request("PUT", "/test/update"); expect(r.status).toBe(503); expect(mock.nextUser).toBe(2); expect(db.writes).toHaveBeenCalledOnce();
});
it("排他ロック内で連続更新を保存し、更新の消失を防ぐ", async () => {
  await start(); const results = await Promise.all([request("PUT", "/test/update"), request("PUT", "/test/update")]);
  expect(results.map(r => r.status)).toEqual([200, 200]); expect(record().nextUser).toBe(4);
});

it("起動後に期限切れになった予約を次のAPI操作で解放して永続化する", async () => {
  await start(); const state = record();
  const s = source("1", "reserved", new Date(Date.now() - 1000).toISOString());
  (state.sources as Map<string, MockSource>).set(s.id, s); db.set(state);
  expect((await request()).status).toBe(200);
  expect(mock.sources.get(s.id)).toMatchObject({ state: "expired", bytes: null, delete_pending: true });
  expect((record().sources as Map<string, MockSource>).get(s.id)).toMatchObject({ state: "expired", bytes: null, delete_pending: true });
  expect(db.writes).toHaveBeenCalledTimes(2);
});

it("未ログインで開発用DBを復元しても利用者のセッションを勝手に作らない", async () => {
  mock.user = null; mock.active = false; session.delete(key);
  await start();
  await start();
  const r = await request();
  expect(r.status).toBe(401);
  expect(mock.user).toBeNull();
  expect(mock.active).toBe(false);
  expect(session.has(key)).toBe(false);
  expect(db.writes).toHaveBeenCalledOnce();
});

it("更新中に永続データが消失した場合は成功を返さない", async () => {
  await start();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { mockHttp } = await import("../src/mocks/persistence");
  server?.use(mockHttp.post("/test/lost-snapshot", () => {
    db.set(undefined);
    throw new Error("snapshot lost");
  }));
  const response = await request("POST", "/test/lost-snapshot");
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ code: "MOCK_STORAGE_FAILED" });
  expect(db.get()).toBeUndefined();
  expect(mock.active).toBe(true);
  expect(db.writes).toHaveBeenCalledOnce();
});
