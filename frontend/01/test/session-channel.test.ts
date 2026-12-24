import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { http } from "../src/api/client";
import { acceptSession, authHttp, clearSession, csrfToken, discardCsrfToken, notifySessionChanged, sessionEpoch, setupChannel } from "../src/auth/session";
import { ApiError } from "../src/api/errors";
import useStore from "../src/store";

vi.mock("../src/api/client", () => ({ http: vi.fn() }));
const request = vi.mocked(http);
const csrf = "c".repeat(43);
const auth = { access_token: "a".repeat(60), token_type: "Bearer" as const, expires_in: 900 as const, user: { id: "1", name: "test", email: "test@example.com" } };
beforeEach(() => { clearSession(false); request.mockReset(); });
afterEach(() => { clearSession(false); vi.unstubAllGlobals(); });

it("CSRF取得は同じセッションで共有し、拒否された値だけ破棄する", async () => {
  request.mockResolvedValueOnce({ csrf_token: csrf });
  const first = csrfToken(); const second = csrfToken();
  await expect(Promise.all([first, second])).resolves.toEqual([csrf, csrf]);
  expect(request).toHaveBeenCalledTimes(1);
  discardCsrfToken("other"); await expect(csrfToken()).resolves.toBe(csrf);
  discardCsrfToken(csrf);
  request.mockResolvedValueOnce({ csrf_token: "d".repeat(43) });
  await expect(csrfToken()).resolves.toBe("d".repeat(43));
  expect(request).toHaveBeenCalledTimes(2);
});
it("CSRF形式不正の後に再取得できる", async () => {
  request.mockResolvedValueOnce({ csrf_token: "bad" });
  await expect(csrfToken()).rejects.toMatchObject({ kind: "INVALID_RESPONSE" });
  request.mockResolvedValueOnce({ csrf_token: csrf });
  await expect(csrfToken()).resolves.toBe(csrf);
});
it("CSRF拒否を受けても元の操作を再送しない", async () => {
  request.mockResolvedValueOnce({ csrf_token: csrf });
  await csrfToken();
  const cause = new ApiError({ kind: "HTTP_ERROR", status: 403, code: "CSRF_INVALID" }, "拒否");
  request.mockRejectedValueOnce(cause);
  await expect(authHttp("/login", "POST", { csrf })).rejects.toBe(cause);
  expect(cause.requestSession).toMatchObject({ path: "/login", authenticated: false });
  expect(request).toHaveBeenCalledTimes(2);
  request.mockResolvedValueOnce({ csrf_token: "d".repeat(43) });
  await expect(csrfToken()).resolves.toBe("d".repeat(43));
});
it("通信途中の予期しない例外を変換せず呼び出し元に返す", async () => {
  const cause = new Error("unexpected");
  request.mockRejectedValueOnce(cause);
  await expect(authHttp("/login", "POST", {})).rejects.toBe(cause);
});
it("他タブの失効通知だけで認証を破棄し、二重登録や通知の反射を防ぐ", () => {
  let listener: (event: MessageEvent<unknown>) => void = () => {};
  const add = vi.fn((_event: string, callback: typeof listener) => { listener = callback; });
  const post = vi.fn();
  vi.stubGlobal("BroadcastChannel", class { addEventListener = add; postMessage = post; });
  acceptSession(auth, sessionEpoch());
  setupChannel(); setupChannel();
  expect(add).toHaveBeenCalledOnce();
  notifySessionChanged(); expect(post).toHaveBeenCalledWith("invalidate");
  listener(new MessageEvent("message", { data: "ignored" }));
  expect(useStore.getState().user).toEqual(auth.user);
  listener(new MessageEvent("message", { data: "invalidate" }));
  expect(useStore.getState().user).toBeNull();
  expect(post).toHaveBeenCalledOnce();
});
