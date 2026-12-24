import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getConfig, login, me, retire, signUp } from "../src/api/authClient";
import { http } from "../src/api/client";
import { acceptSession, clearSession, sessionEpoch } from "../src/auth/session";
import useStore from "../src/store";
import type { AuthView } from "../src/types/auth";

vi.mock("../src/api/client", () => ({ http: vi.fn() }));
const request = vi.mocked(http);
const csrf = "c".repeat(43);
const auth: AuthView = {
  access_token: "a".repeat(60), token_type: "Bearer", expires_in: 900,
  user: { id: "1", name: "test", email: "test@example.com" },
};
const input = { email: auth.user.email, password: "test-password" };
beforeEach(() => {
  clearSession(false);
  request.mockReset();
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("navigator", { locks: { request: (_name: string, action: () => Promise<unknown>) => action() } });
});
afterEach(() => { clearSession(false); vi.unstubAllGlobals(); });

it.each([0, -1, "2", null])("不正なStageを拒否: %s", async stage => {
  request.mockResolvedValueOnce({ stage, min_password: 8 });
  await expect(getConfig()).rejects.toMatchObject({ kind: "INVALID_RESPONSE" });
});
it("最小文字数0を拒否", async () => {
  request.mockResolvedValueOnce({ stage: 2, min_password: 0 });
  await expect(getConfig()).rejects.toMatchObject({ kind: "INVALID_RESPONSE" });
});
it.each(["https://storage.example.test", 123])("設定値を検証して返す: %s", async origin => {
  request.mockResolvedValueOnce({ stage: 4, min_password: 8, storage_origin: origin, saves: true, reads: true });
  await expect(getConfig()).resolves.toEqual({ stage: 4, min_password: 8, storage_origin: typeof origin === "string" ? origin : "", saves: true, reads: true });
});
it.each(["signup", "login"] as const)("%sはCSRF付きで一度送信し、利用者情報を保存", async path => {
  const body = path === "signup" ? { ...input, name: auth.user.name } : input;
  request.mockResolvedValueOnce({ csrf_token: csrf }).mockResolvedValueOnce(auth);
  const previous = sessionEpoch();
  await expect(path === "signup" ? signUp({ ...input, name: auth.user.name }) : login(input)).resolves.toEqual(auth.user);
  expect(request.mock.calls).toEqual([["/csrf", "GET"], [`/${path}`, "POST", { body, csrf }]]);
  expect(useStore.getState().user).toEqual(auth.user);
  expect(sessionEpoch()).toBe(previous + 1);
});
it("不正な認証応答ではログインしない", async () => {
  request.mockResolvedValueOnce({ csrf_token: csrf }).mockResolvedValueOnce({ ...auth, token_type: "Basic" });
  await expect(login(input)).rejects.toMatchObject({ kind: "INVALID_RESPONSE" });
  expect(useStore.getState().user).toBeNull();
});
it("CSRF取得中にセッションが変わったら認証を送信しない", async () => {
  request.mockImplementationOnce(async () => { clearSession(false); return { csrf_token: csrf }; });
  await expect(login(input)).rejects.toMatchObject({ kind: "SESSION_CHANGED" });
  expect(request).toHaveBeenCalledTimes(1);
});
it("meは認証付きで本人情報を検証", async () => {
  acceptSession(auth, sessionEpoch());
  request.mockResolvedValueOnce({ user: auth.user }).mockResolvedValueOnce({ user: { ...auth.user, id: "0" } });
  await expect(me()).resolves.toEqual(auth.user);
  expect(request).toHaveBeenCalledWith("/me", "GET", expect.objectContaining({ access: auth.access_token }));
  await expect(me()).rejects.toMatchObject({ kind: "INVALID_RESPONSE" });
});
it("退会受付が不正なら認証を消さない", async () => {
  acceptSession(auth, sessionEpoch());
  request.mockResolvedValueOnce({ csrf_token: csrf }).mockResolvedValueOnce({ status: "unknown" });
  await expect(retire("test-password")).rejects.toMatchObject({ kind: "INVALID_RESPONSE" });
  expect(useStore.getState().user).toEqual(auth.user);
});
