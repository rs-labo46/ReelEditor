// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import axiosApi from "../src/api/axios";
import { ApiError } from "../src/api/errors";
import {
  acceptSession,
  authHttp,
  clearSession,
  csrfToken,
  sessionEpoch,
  sessionRevision,
  sessionHttp,
} from "../src/auth/session";

import useStore from "../src/store";
import { useError } from "../src/hooks/useErrors";

function login(id: string) {
  acceptSession(
    {
      user: { id, name: id, email: id + "@example.com" },
      token_type: "Bearer",
      expires_in: 900,
      access_token: "test-token",
    },
    sessionEpoch(),
  );
}

function screen() {
  const client = new QueryClient();
  return renderHook(
    () => {
      const { switchErrorHandling } = useError();
      return { handle: switchErrorHandling, path: useLocation().pathname };
    },
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <MemoryRouter>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </MemoryRouter>
      ),
    },
  );
}

function response(status: number, code: string) {
  return { status, headers: {}, data: JSON.stringify({ code, message: code }) };
}

afterEach(() => {
  cleanup();
  clearSession(false);
  vi.restoreAllMocks();
});

it("認証付きAPIの失効時にログインへ戻す", async () => {
  login("1");
  const ui = screen();
  vi.spyOn(axiosApi, "request").mockResolvedValue(
    response(401, "AUTH_REQUIRED"),
  );
  await act(async () => {
    await sessionHttp("/projects", "GET").catch(ui.result.current.handle);
  });
  expect(ui.result.current.path).toBe("/login");
  expect(useStore.getState().user).toBeNull();
});

it("退会のパスワード違いと公開APIの401は元の画面で表示する", async () => {
  login("1");
  const ui = screen();
  const req = vi.spyOn(axiosApi, "request");
  req.mockResolvedValueOnce(response(401, "PASSWORD_MISMATCH"));
  expect(
    await authHttp("/me", "DELETE", { access: "test-token" }).catch(
      ui.result.current.handle,
    ),
  ).toBe("PASSWORD_MISMATCH");
  req.mockResolvedValueOnce(response(401, "AUTH_REQUIRED"));
  await authHttp("/refresh", "POST", {}).catch(ui.result.current.handle);
  expect(ui.result.current.path).toBe("/");
  expect(useStore.getState().user?.id).toBe("1");
});

it("前の利用者の401が遅れて届いても新しいログインを維持する", async () => {
  login("1");
  const ui = screen();
  vi.spyOn(axiosApi, "request").mockImplementationOnce(async () => {
    login("2");
    return response(401, "AUTH_REQUIRED");
  });
  await sessionHttp("/projects", "GET").catch(ui.result.current.handle);
  expect(ui.result.current.path).toBe("/");
  expect(useStore.getState().user?.id).toBe("2");
});

it("CSRF拒否をフックに渡すと確認値を取得し直し、元のPOSTは一度だけ送る", async () => {
  const ui = screen();
  const req = vi.spyOn(axiosApi, "request");
  const first = "a".repeat(43);
  const next = "b".repeat(43);
  req.mockResolvedValueOnce({
    status: 200,
    data: JSON.stringify({ csrf_token: first }),
  });
  const csrf = await csrfToken();
  req.mockResolvedValueOnce(response(403, "CSRF_INVALID"));
  req.mockResolvedValueOnce({
    status: 200,
    data: JSON.stringify({ csrf_token: next }),
  });
  const message = await authHttp("/signup", "POST", { csrf }).catch(
    ui.result.current.handle,
  );
  expect(message).toContain("確認値を更新しました");
  expect(await csrfToken()).toBe(next);
  expect(
    req.mock.calls.map(([options]) => [options.method, options.url]),
  ).toEqual([
    ["GET", "/csrf"],
    ["POST", "/signup"],
    ["GET", "/csrf"],
  ]);
});

it("回数制限は確認番号付きで表示し、再送や画面遷移を行わない", async () => {
  login("1");
  const ui = screen();
  const req = vi.spyOn(axiosApi, "request").mockResolvedValueOnce({
    ...response(429, "RATE_LIMITED"),
    headers: { "x-request-id": "demo-123" },
  });
  expect(
    await sessionHttp("/projects", "GET").catch(ui.result.current.handle),
  ).toBe("RATE_LIMITED（確認番号：demo-123）");
  expect(req).toHaveBeenCalledTimes(1);
  expect(ui.result.current.path).toBe("/");
  expect(useStore.getState().user?.id).toBe("1");
});

it("Logoutの401では全端末ログアウトが未確認と表示し、ローカルだけ消さない", async () => {
  login("1");
  const ui = screen();
  vi.spyOn(axiosApi, "request").mockResolvedValue(
    response(401, "AUTH_REQUIRED"),
  );
  const message = await authHttp("/logout", "POST", {
    access: "test-token",
  }).catch(ui.result.current.handle);
  expect(message).toContain("全端末からのログアウトを確認できません");
  expect(ui.result.current.path).toBe("/");
  expect(useStore.getState().user?.id).toBe("1");
});

it("期限更新前のAccess Tokenへの遅延401で更新後の認証を消さない", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  login("1");
  const ui = screen();
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("navigator", {
    locks: {
      request: (_name: string, action: () => Promise<unknown>) => action(),
    },
  });
  let begin: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    begin = resolve;
  });
  let finish: (value: ReturnType<typeof response>) => void = () => {};
  const late = new Promise<ReturnType<typeof response>>((resolve) => {
    finish = resolve;
  });
  const user = { id: "1", name: "1", email: "1@example.com" };
  const request = vi.spyOn(axiosApi, "request");
  request.mockImplementationOnce(async () => {
    begin();
    return late;
  });
  request.mockResolvedValueOnce({
    status: 200,
    headers: {},
    data: JSON.stringify({ csrf_token: "c".repeat(43) }),
  });
  request.mockResolvedValueOnce({
    status: 200,
    headers: {},
    data: JSON.stringify({
      access_token: "r".repeat(60),
      token_type: "Bearer",
      expires_in: 900,
      user,
    }),
  });
  request.mockResolvedValueOnce({
    status: 200,
    headers: {},
    data: JSON.stringify({ user }),
  });
  try {
    const oldRequest = sessionHttp("/projects", "GET").catch(
      ui.result.current.handle,
    );
    await started;
    clock.mockReturnValue(1_901_000);
    await act(async () => {
      await sessionHttp("/me", "GET");
    });
    finish(response(401, "AUTH_REQUIRED"));
    expect(await oldRequest).toContain("認証情報が更新されました");
    expect(ui.result.current.path).toBe("/");
    expect(useStore.getState().user?.id).toBe("1");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("エラー情報がない場合は指定された代替メッセージを返す", async () => {
  const ui = screen();
  expect(await ui.result.current.handle(null, "保存できませんでした")).toBe("保存できませんでした");
  expect(ui.result.current.path).toBe("/");
});

it("CSRFの拒否でも通信開始時の情報がなければ再取得しない", async () => {
  const ui = screen();
  const request = vi.spyOn(axiosApi, "request");
  const error = new ApiError({ kind: "HTTP_ERROR", status: 403, code: "CSRF_INVALID" }, "拒否");
  expect(await ui.result.current.handle(error)).toBe("拒否");
  expect(request).not.toHaveBeenCalled();
});

it("前利用者のCSRF拒否を新しい利用者のセッションに適用しない", async () => {
  login("1");
  const error = new ApiError({ kind: "HTTP_ERROR", status: 403, code: "CSRF_INVALID" }, "拒否");
  error.requestSession = { epoch: sessionEpoch(), revision: sessionRevision(), path: "/signup", authenticated: false };
  login("2");
  const ui = screen();
  const request = vi.spyOn(axiosApi, "request");
  expect(await ui.result.current.handle(error)).toBe("ログイン状態が変更されました");
  expect(request).not.toHaveBeenCalled();
  expect(useStore.getState().user?.id).toBe("2");
});

it("CSRF再取得に失敗した場合は操作を再送せず取得失敗を表示する", async () => {
  const ui = screen();
  const error = new ApiError({ kind: "HTTP_ERROR", status: 403, code: "CSRF_INVALID" }, "拒否");
  error.requestSession = { epoch: sessionEpoch(), revision: sessionRevision(), path: "/signup", authenticated: false };
  const request = vi.spyOn(axiosApi, "request").mockResolvedValueOnce(response(503, "UNAVAILABLE"));
  expect(await ui.result.current.handle(error)).toBe("UNAVAILABLE");
  expect(request).toHaveBeenCalledTimes(1);
  expect(ui.result.current.path).toBe("/");
});

it("CSRF再取得中に利用者が変わったら元の操作をやり直すよう促さない", async () => {
  login("1"); const ui = screen();
  const error = new ApiError({ kind: "HTTP_ERROR", status: 403, code: "CSRF_INVALID" }, "拒否");
  error.requestSession = { epoch: sessionEpoch(), revision: sessionRevision(), path: "/signup", authenticated: false };
  const request = vi.spyOn(axiosApi, "request").mockImplementationOnce(async () => { login("2"); return { status: 200, data: JSON.stringify({ csrf_token: "z".repeat(43) }) }; });
  expect(await ui.result.current.handle(error)).toBe("ログイン状態が変更されました");
  expect(request).toHaveBeenCalledOnce(); expect(useStore.getState().user?.id).toBe("2"); expect(ui.result.current.path).toBe("/");
});


it("確認値を取得済みでも通知の反映前に認証が変わったら再操作を促さない", async () => {
  login("1");
  const ui = screen();
  const request = vi.spyOn(axiosApi, "request").mockResolvedValueOnce({ status: 200, data: JSON.stringify({ csrf_token: "z".repeat(43) }) });
  await csrfToken();
  const error = new ApiError({ kind: "HTTP_ERROR", status: 403, code: "CSRF_INVALID" }, "拒否");
  error.requestSession = { epoch: sessionEpoch(), revision: sessionRevision(), path: "/signup", authenticated: false };
  // 他のリクエストが確認値を更新済みで、画面への通知を待つ間に利用者が切り替わる。
  const pending = ui.result.current.handle(error);
  await act(async () => { login("2"); });
  expect(await pending).toBe("ログイン状態が変更されました");
  expect(request).toHaveBeenCalledOnce();
  expect(useStore.getState().user?.id).toBe("2");
  expect(ui.result.current.path).toBe("/");
});
