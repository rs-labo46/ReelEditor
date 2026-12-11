import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { restore, retire } from "../src/api/authClient";
import { http } from "../src/api/client";
import {
  acceptSession,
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
