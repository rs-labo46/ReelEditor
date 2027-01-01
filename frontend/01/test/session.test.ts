import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { logoutAll, restore, retire } from "../src/api/authClient";
import { http } from "../src/api/client";
import { ApiError } from "../src/api/errors";
import useStore from "../src/store";
import {
  acceptSession,
  csrfToken,
  discardCsrfToken,
  clearSession,
  sessionEpoch,
  sessionHttp,
} from "../src/auth/session";
import type { AuthView } from "../src/types/auth";

vi.mock("../src/api/client", () => ({ http: vi.fn() }));

const csrf = "c".repeat(43);
const auth: AuthView = {
  access_token: "a".repeat(60),
  token_type: "Bearer",
  expires_in: 900,
  user: { id: "1", name: "テスト", email: "demo@example.com" },
};

beforeEach(() => {
  clearSession(false);
  vi.resetAllMocks();
  vi.stubGlobal("BroadcastChannel", undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("未ログインの場合は認証済み通信を送信しない", async () => {
  await expect(sessionHttp("/projects", "GET")).rejects.toMatchObject({
    kind: "AUTH_REQUIRED",
    status: null,
  });
  expect(http).not.toHaveBeenCalled();
});

it("更新APIにAccess TokenとCSRF確認値を付ける", async () => {
  acceptSession(auth, sessionEpoch());
  vi.mocked(http).mockResolvedValueOnce({ csrf_token: csrf });
  vi.mocked(http).mockResolvedValueOnce({ project: {} });
  const body = { name: "旅行", create_key: "key-1" };
  const signal = new AbortController().signal;

  await expect(sessionHttp("/projects", "POST", body, signal)).resolves.toEqual(
    {
      project: {},
    },
  );
  expect(http).toHaveBeenNthCalledWith(1, "/csrf", "GET");
  expect(http).toHaveBeenNthCalledWith(2, "/projects", "POST", {
    body,
    access: auth.access_token,
    csrf,
    signal,
  });
});

it("ログアウト後に届いた応答を拒否する", async () => {
  acceptSession(auth, sessionEpoch());
  vi.mocked(http).mockImplementationOnce(async () => {
    clearSession(false);
    return { projects: [] };
  });
  await expect(sessionHttp("/projects", "GET")).rejects.toMatchObject({
    kind: "SESSION_CHANGED",
  });
});

it("同じ利用者の再認証後も、以前の認証情報で始めた通信の応答を拒否する", async () => {
  acceptSession(auth, sessionEpoch());
  vi.mocked(http).mockImplementationOnce(async () => {
    acceptSession({ ...auth, access_token: "b".repeat(60) }, sessionEpoch());
    return { projects: [] };
  });
  await expect(sessionHttp("/projects", "GET")).rejects.toMatchObject({
    kind: "SESSION_CHANGED",
  });
});

it("同じタブで同時にログインを復元するときは通信を共有する", async () => {
  vi.stubGlobal("navigator", {
    locks: {
      request: (_name: string, action: () => Promise<unknown>) => action(),
    },
  });
  vi.mocked(http)
    .mockResolvedValueOnce({ csrf_token: csrf })
    .mockResolvedValueOnce(auth);

  const first = restore();
  const second = restore();
  expect(first).toBe(second);
  await expect(first).resolves.toEqual(auth.user);
  await expect(restore()).resolves.toEqual(auth.user);
  expect(http).toHaveBeenCalledTimes(2);
  expect(http).toHaveBeenNthCalledWith(2, "/refresh", "POST", { csrf });
});

it("退会の認証ロック待機中に利用者が変わった場合は退会APIを送信しない", async () => {
  acceptSession(auth, sessionEpoch());
  let release: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal("navigator", {
    locks: {
      request: async (_name: string, action: () => Promise<unknown>) => {
        await ready;
        return action();
      },
    },
  });
  const pending = retire("password123");
  acceptSession({ ...auth, user: { ...auth.user, id: "2" } }, sessionEpoch());
  release();
  await expect(pending).rejects.toMatchObject({ kind: "SESSION_CHANGED" });
  expect(http).not.toHaveBeenCalled();
});

// 実際のWeb Locksと同じく、先の処理が完了するまで次の処理を待機させる。
function serialLocks() {
  let tail: Promise<unknown> = Promise.resolve();
  const request = vi.fn((_name: string, action: () => Promise<unknown>) => {
    const result = tail.then(action);
    tail = result.catch(() => undefined);
    return result;
  });
  vi.stubGlobal("navigator", { locks: { request } });
  return request;
}

const renewed: AuthView = { ...auth, access_token: "b".repeat(60) };

function advanceSession(seconds = 901) {
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  acceptSession(auth, sessionEpoch());
  now.mockReturnValue(1_000_000 + seconds * 1000);
}

function unauthorized() {
  return new ApiError(
    { kind: "HTTP_ERROR", status: 401, code: "AUTH_REQUIRED" },
    "認証が必要です",
  );
}

it("有効期限30秒前から更新し、期限切れのAccess Tokenを送らない", async () => {
  serialLocks();
  advanceSession(870);
  vi.mocked(http)
    .mockResolvedValueOnce({ csrf_token: csrf })
    .mockResolvedValueOnce(renewed)
    .mockResolvedValueOnce({ user: auth.user });
  const epoch = sessionEpoch();
  await expect(sessionHttp("/me", "GET")).resolves.toEqual({ user: auth.user });
  expect(http).toHaveBeenCalledTimes(3);
  expect(http).toHaveBeenNthCalledWith(2, "/refresh", "POST", { csrf });
  expect(http).toHaveBeenNthCalledWith(
    3,
    "/me",
    "GET",
    expect.objectContaining({ access: renewed.access_token }),
  );
  expect(sessionEpoch()).toBe(epoch);
});

it("期限切れ後のログアウトは同じロック内で更新してから一度だけ実行する", async () => {
  const request = serialLocks();
  advanceSession();
  vi.mocked(http)
    .mockResolvedValueOnce({ csrf_token: csrf })
    .mockResolvedValueOnce(renewed)
    .mockResolvedValueOnce(null);
  await expect(logoutAll()).resolves.toBeUndefined();
  expect(request).toHaveBeenCalledTimes(1);
  expect(http).toHaveBeenCalledTimes(3);
  expect(http).toHaveBeenNthCalledWith(2, "/refresh", "POST", { csrf });
  expect(http).toHaveBeenNthCalledWith(
    3,
    "/logout",
    "POST",
    expect.objectContaining({
      access: renewed.access_token,
      csrf,
      expectedStatus: 204,
    }),
  );
  expect(useStore.getState().user).toBeNull();
  vi.mocked(http)
    .mockResolvedValueOnce({ csrf_token: csrf })
    .mockRejectedValueOnce(unauthorized());
  await expect(restore()).resolves.toBeNull();
  expect(useStore.getState().user).toBeNull();
});

it("期限切れの認証必須APIが重なってもRefreshは一度だけ実行する", async () => {
  serialLocks();
  advanceSession();
  vi.mocked(http).mockImplementation(async (path) => {
    if (path === "/csrf") return { csrf_token: csrf };
    if (path === "/refresh") return renewed;
    return { user: auth.user };
  });
  await Promise.all([sessionHttp("/me", "GET"), sessionHttp("/me", "GET")]);
  expect(
    vi.mocked(http).mock.calls.filter(([path]) => path === "/refresh"),
  ).toHaveLength(1);
  const requests = vi
    .mocked(http)
    .mock.calls.filter(([path]) => path === "/me");
  expect(requests).toHaveLength(2);
  for (const request of requests)
    expect(request[2]?.access).toBe(renewed.access_token);
});

it("Refreshが401の場合、全端末ログアウト成功を返さない", async () => {
  serialLocks();
  advanceSession();
  vi.mocked(http)
    .mockResolvedValueOnce({ csrf_token: csrf })
    .mockRejectedValueOnce(unauthorized());
  await expect(logoutAll()).rejects.toMatchObject({ kind: "AUTH_REQUIRED" });
  expect(http).toHaveBeenCalledTimes(2);
  expect(useStore.getState().user).toBeNull();
});

it("Refreshが503の場合、認証状態を消さずログアウトも実行しない", async () => {
  serialLocks();
  advanceSession();
  vi.mocked(http)
    .mockResolvedValueOnce({ csrf_token: csrf })
    .mockRejectedValueOnce(
      new ApiError(
        { kind: "HTTP_ERROR", status: 503, code: "UNAVAILABLE" },
        "停止中",
      ),
    );
  await expect(logoutAll()).rejects.toMatchObject({ status: 503 });
  expect(http).toHaveBeenCalledTimes(2);
  expect(useStore.getState().user).toEqual(auth.user);
});

it("Refreshで別利用者が返った場合、その利用者のログアウトを実行しない", async () => {
  serialLocks();
  advanceSession();
  vi.mocked(http)
    .mockResolvedValueOnce({ csrf_token: csrf })
    .mockResolvedValueOnce({
      ...renewed,
      user: { ...auth.user, id: "2" },
    });
  await expect(logoutAll()).rejects.toMatchObject({ kind: "SESSION_CHANGED" });
  expect(http).toHaveBeenCalledTimes(2);
  expect(useStore.getState().user).toBeNull();
});

it("ログアウトのロック待機中に利用者が変われば通信しない", async () => {
  serialLocks();
  acceptSession(auth, sessionEpoch());
  const pending = logoutAll();
  acceptSession({ ...auth, user: { ...auth.user, id: "2" } }, sessionEpoch());
  await expect(pending).rejects.toMatchObject({ kind: "SESSION_CHANGED" });
  expect(http).not.toHaveBeenCalled();
  expect(useStore.getState().user?.id).toBe("2");
});

it("Logout自体の401では成功扱いせず、現在の認証を保持する", async () => {
  serialLocks();
  acceptSession(auth, sessionEpoch());
  vi.mocked(http)
    .mockResolvedValueOnce({ csrf_token: csrf })
    .mockRejectedValueOnce(unauthorized());
  await expect(logoutAll()).rejects.toMatchObject({ status: 401 });
  expect(useStore.getState().user).toEqual(auth.user);
  expect(http).toHaveBeenCalledTimes(2);
});

it("未ログイン状態で全端末ログアウト成功を返さない", async () => {
  serialLocks();
  await expect(logoutAll()).rejects.toMatchObject({ kind: "AUTH_REQUIRED" });
  expect(http).not.toHaveBeenCalled();
});

it("期限切れの退会もロックを二重取得せず、更新したAccess Tokenで一度だけ実行する", async () => {
  const request = serialLocks();
  advanceSession();
  vi.mocked(http)
    .mockResolvedValueOnce({ csrf_token: csrf })
    .mockResolvedValueOnce(renewed)
    .mockResolvedValueOnce({ status: "deleting" });
  await expect(retire("password123")).resolves.toBeUndefined();
  expect(request).toHaveBeenCalledTimes(1);
  expect(http).toHaveBeenNthCalledWith(
    3,
    "/me",
    "DELETE",
    expect.objectContaining({
      access: renewed.access_token,
      body: { password: "password123", confirm: true },
    }),
  );
});

it("期限まで31秒ある場合は不要なRefreshを送信しない", async () => {
  serialLocks();
  advanceSession(869);
  vi.mocked(http).mockResolvedValueOnce({ user: auth.user });
  await expect(sessionHttp("/me", "GET")).resolves.toEqual({ user: auth.user });
  expect(http).toHaveBeenCalledTimes(1);
  expect(http).toHaveBeenCalledWith(
    "/me",
    "GET",
    expect.objectContaining({ access: auth.access_token }),
  );
});

it("CSRF取得中に期限切れになっても古いAccess Tokenを送信しない", async () => {
  serialLocks();
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  acceptSession(auth, sessionEpoch());
  clock.mockReturnValue(1_869_000);
  vi.mocked(http)
    .mockImplementationOnce(async () => {
      clock.mockReturnValue(1_901_000);
      return { csrf_token: csrf };
    })
    .mockResolvedValueOnce(renewed)
    .mockResolvedValueOnce({ project: {} });
  const body = { name: "test", create_key: "key-1" };
  await sessionHttp("/projects", "POST", body);
  expect(http).toHaveBeenCalledTimes(3);
  expect(http).toHaveBeenNthCalledWith(2, "/refresh", "POST", { csrf });
  expect(http).toHaveBeenNthCalledWith(
    3,
    "/projects",
    "POST",
    expect.objectContaining({
      access: renewed.access_token,
      csrf,
      body,
    }),
  );
});

it("Refreshの応答形式が不正なら元の更新操作を送信しない", async () => {
  serialLocks();
  advanceSession();
  vi.mocked(http)
    .mockResolvedValueOnce({ csrf_token: csrf })
    .mockResolvedValueOnce({ ...renewed, expires_in: 0 });
  await expect(logoutAll()).rejects.toMatchObject({ kind: "INVALID_RESPONSE" });
  expect(http).toHaveBeenCalledTimes(2);
  expect(useStore.getState().user).toEqual(auth.user);
});

it("Logoutの401では自動再送せず、次の手動操作でRefreshする", async () => {
  serialLocks();
  acceptSession(auth, sessionEpoch());
  vi.mocked(http)
    .mockResolvedValueOnce({ csrf_token: csrf })
    .mockRejectedValueOnce(unauthorized());
  await expect(logoutAll()).rejects.toMatchObject({ status: 401 });
  expect(http).toHaveBeenCalledTimes(2);
  vi.mocked(http).mockResolvedValueOnce(renewed).mockResolvedValueOnce(null);
  await expect(logoutAll()).resolves.toBeUndefined();
  expect(http).toHaveBeenNthCalledWith(3, "/refresh", "POST", { csrf });
  expect(http).toHaveBeenNthCalledWith(
    4,
    "/logout",
    "POST",
    expect.objectContaining({
      access: renewed.access_token,
      expectedStatus: 204,
    }),
  );
});

it("認証更新済みでも元の更新APIが401なら自動再送しない", async () => {
  serialLocks();
  advanceSession();
  vi.mocked(http)
    .mockResolvedValueOnce({ csrf_token: csrf })
    .mockResolvedValueOnce(renewed)
    .mockRejectedValueOnce(unauthorized());
  await expect(
    sessionHttp("/projects", "POST", { name: "test" }),
  ).rejects.toMatchObject({ status: 401 });
  expect(http).toHaveBeenCalledTimes(3);
  expect(
    vi.mocked(http).mock.calls.filter(([path]) => path === "/projects"),
  ).toHaveLength(1);
});

it("中断された認証必須通信のためにRefreshを送信しない", async () => {
  serialLocks();
  advanceSession();
  const controller = new AbortController();
  controller.abort();
  await expect(
    sessionHttp("/me", "GET", undefined, controller.signal),
  ).rejects.toMatchObject({ kind: "CANCELED" });
  expect(http).not.toHaveBeenCalled();
});

it("ログアウトと期限切れの認証必須APIが競合しても失効後に操作を送らない", async () => {
  serialLocks();
  advanceSession();
  let beginRefresh: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    beginRefresh = resolve;
  });
  let endRefresh: (value: AuthView) => void = () => {};
  const response = new Promise<AuthView>((resolve) => {
    endRefresh = resolve;
  });
  vi.mocked(http).mockImplementation(async (path) => {
    if (path === "/csrf") return { csrf_token: csrf };
    if (path === "/refresh") {
      beginRefresh();
      return response;
    }
    if (path === "/logout") return null;
    throw new Error(`unexpected request: ${path}`);
  });
  const logout = logoutAll();
  await started;
  const operation = sessionHttp("/me", "GET");
  const rejected = expect(operation).rejects.toMatchObject({
    kind: "SESSION_CHANGED",
  });
  endRefresh(renewed);
  await logout;
  await rejected;
  expect(vi.mocked(http).mock.calls.map(([path]) => path)).toEqual([
    "/csrf",
    "/refresh",
    "/logout",
  ]);
  expect(useStore.getState().user).toBeNull();
});

it("Web Locks未対応では認証更新を拒否し通信しない", async () => {
  vi.stubGlobal("navigator", {});
  await expect(restore()).rejects.toMatchObject({ kind: "UNSUPPORTED_BROWSER" });
  expect(http).not.toHaveBeenCalled();
});
it("復元処理中に利用者が変われば古い応答を破棄する", async () => {
  serialLocks();
  vi.mocked(http).mockResolvedValueOnce({ csrf_token: csrf }).mockImplementationOnce(async () => {
    acceptSession({ ...auth, user: { ...auth.user, id: "2" } }, sessionEpoch());
    return auth;
  });
  await expect(restore()).resolves.toBeNull();
  expect(useStore.getState().user?.id).toBe("2");
});
it("Refresh開始から15分経過した応答のトークンを送信しない", async () => {
  serialLocks();
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  acceptSession(auth, sessionEpoch());
  clock.mockReturnValue(1_901_000);
  vi.mocked(http).mockResolvedValueOnce({ csrf_token: csrf }).mockImplementationOnce(async () => {
    clock.mockReturnValue(2_801_000);
    return renewed;
  });
  await expect(sessionHttp("/me", "GET")).rejects.toMatchObject({ kind: "REQUEST_FAILED" });
  expect(http).toHaveBeenCalledTimes(2);
});

it("ロック待機中に別の処理が同じ認証を更新した場合はRefreshを重複送信しない", async () => {
  serialLocks();
  advanceSession();
  // 先に認証必須APIがロックを取得し、起動時復元が同じ世代で後ろに並ぶ。
  let begin: () => void = () => {};
  const started = new Promise<void>(resolve => { begin = resolve; });
  let finish: (auth: AuthView) => void = () => {};
  vi.mocked(http).mockReset().mockImplementation(async path => {
    if (path === "/csrf") return { csrf_token: csrf };
    if (path === "/refresh") { begin(); return new Promise<AuthView>(resolve => { finish = resolve; }); }
    return { user: auth.user };
  });
  const operation = sessionHttp("/me", "GET");
  await started;
  const restoring = restore();
  finish(renewed);
  await expect(restoring).resolves.toEqual(auth.user);
  await expect(operation).resolves.toEqual({ user: auth.user });
  expect(vi.mocked(http).mock.calls.filter(([path]) => path === "/refresh")).toHaveLength(1);
});

it("古い利用者のCSRF取得完了で新しい取得を破棄しない", async () => {
  let oldFinish: (value: { csrf_token: string }) => void = () => {};
  let newFinish: (value: { csrf_token: string }) => void = () => {};
  vi.mocked(http).mockReturnValueOnce(new Promise(resolve => { oldFinish = resolve; })).mockReturnValueOnce(new Promise(resolve => { newFinish = resolve; }));
  const previous = csrfToken();
  const rejected = expect(previous).rejects.toMatchObject({ kind: "SESSION_CHANGED" });
  clearSession(false);
  const current = csrfToken();
  oldFinish({ csrf_token: csrf });
  await rejected;
  const shared = csrfToken();
  newFinish({ csrf_token: "d".repeat(43) });
  await expect(Promise.all([current, shared])).resolves.toEqual(["d".repeat(43), "d".repeat(43)]);
  expect(http).toHaveBeenCalledTimes(2);
});

it("古い復元処理の終了後も新しい認証世代の復元処理を共有する", async () => {
  vi.stubGlobal("navigator", { locks: { request: (_name: string, action: () => Promise<unknown>) => action() } });
  let oldFinish: (value: unknown) => void = () => {};
  let newFinish: (value: unknown) => void = () => {};
  const oldCsrf = new Promise<unknown>(resolve => { oldFinish = resolve; });
  const newCsrf = new Promise<unknown>(resolve => { newFinish = resolve; });
  vi.mocked(http).mockReturnValueOnce(oldCsrf).mockReturnValueOnce(newCsrf).mockResolvedValueOnce(auth);
  const old = restore(); clearSession(false); const current = restore();
  oldFinish({ csrf_token: csrf }); await expect(old).resolves.toBeNull();
  expect(restore()).toBe(current);
  newFinish({ csrf_token: csrf }); await expect(current).resolves.toEqual(auth.user);
  expect(vi.mocked(http).mock.calls.filter(([path]) => path === "/refresh")).toHaveLength(1);
});


it("並行通信で確認値が破棄されても送信済みの操作を自動再送しない", async () => {
  acceptSession(auth, sessionEpoch());
  vi.mocked(http).mockResolvedValueOnce({ csrf_token: csrf });
  await csrfToken();
  const body = { name: "旅行", create_key: "parallel-key" };
  vi.mocked(http).mockRejectedValueOnce(new ApiError({ kind: "HTTP_ERROR", status: 403, code: "CSRF_INVALID" }, "確認値が拒否されました"));
  const pending = sessionHttp("/projects", "POST", body);
  // 別の通信が先に拒否され、準備済みの確認値だけがキャッシュから破棄された状態。
  discardCsrfToken(csrf);
  await expect(pending).rejects.toMatchObject({ status: 403, code: "CSRF_INVALID" });
  expect(http).toHaveBeenCalledTimes(2);
  expect(http).toHaveBeenLastCalledWith("/projects", "POST", { body, access: auth.access_token, csrf, signal: undefined });
});
