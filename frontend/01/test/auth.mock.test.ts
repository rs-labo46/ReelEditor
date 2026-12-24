import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setupServer } from "msw/node";
import { authHandlers } from "../src/mocks/auth";
import { mock } from "../src/mocks/state";

const server = setupServer(...authHandlers);
const base = "http://localhost";
const accounts = new Map(mock.accounts);
const demo = { email: "demo@example.com", password: "password123" };
const registration = { name: "  test  ", email: " TEST@EXAMPLE.COM ", password: "test-password" };
let storage: Map<string, string>;
beforeEach(() => {
  mock.accounts = new Map(accounts); mock.user = null; mock.active = false; mock.deleting = false; mock.nextUser = 2;
  storage = new Map();
  vi.stubGlobal("location", new URL(base));
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } });
  vi.stubEnv("VITE_MOCK_SCENARIO", "normal"); vi.stubEnv("VITE_MOCK_STAGE", "2");
  server.listen({ onUnhandledFrame: "error" });
});
afterEach(() => { server.close(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
function send(path: string, method: string, body?: unknown, authorized = false, csrf = true, raw?: string) {
  const headers: Record<string, string> = {};
  if (authorized) headers.Authorization = `Bearer ${mock.access}`;
  if (csrf) headers["X-CSRF-Token"] = mock.csrf;
  if (body !== undefined || raw !== undefined) headers["Content-Type"] = "application/json";
  return fetch(`${base}/api${path}`, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
}
async function status(response: Promise<Response>, expected: number, code?: string) {
  const r = await response; expect(r.status).toBe(expected);
  if (code) expect(await r.json()).toMatchObject({ code });
  return r;
}
it("第2編で新規登録・自動ログイン・Refresh・ログアウトを通す", async () => {
  const r = await status(send("/signup", "POST", registration), 201);
  expect(await r.json()).toMatchObject({ user: { id: "2", name: "test", email: "test@example.com" }, token_type: "Bearer", expires_in: 900 });
  expect(JSON.stringify(mock.accounts.get("test@example.com"))).not.toContain(registration.password);
  expect(storage.get("reeleditor-mock-user")).not.toContain(registration.password);
  await status(send("/signup", "POST", registration), 409, "EMAIL_USED");
  expect(await (await status(send("/me", "GET", undefined, true), 200)).json()).toMatchObject({ user: { id: "2" } });
  await status(send("/refresh", "POST"), 200);
  await status(send("/logout", "POST", undefined, true), 204);
  expect(mock.active).toBe(false); expect(storage.size).toBe(0);
  await status(send("/me", "GET", undefined, true), 401, "AUTH_REQUIRED");
  await status(send("/refresh", "POST"), 401, "AUTH_REQUIRED");
});
it.each([null, {}, { ...registration, name: 4 }, { ...registration, email: 3 }, { ...registration, password: null }, { ...registration, name: " " }, { ...registration, name: "a".repeat(51) }, { ...registration, password: "short" }, { ...registration, email: "bad" }])("不正登録情報を拒否 %#", async body => {
  await status(send("/signup", "POST", body), 400, "INVALID_INPUT");
  expect(mock.accounts.size).toBe(accounts.size); expect(mock.user).toBeNull();
});
it("JSON解析に失敗した登録・ログインを拒否", async () => {
  await status(send("/signup", "POST", undefined, false, true, "{"), 400, "INVALID_INPUT");
  await status(send("/login", "POST", undefined, false, true, "{"), 401, "AUTH_FAILED");
});
it.each(["/signup", "/login", "/refresh", "/logout"])("%sで不正CSRFを拒否", async path => {
  await status(send(path, "POST", registration, true, false), 403, "CSRF_INVALID");
});
it("ログインの正常系・存在しないアカウント・不正パスワード・削除中を区別", async () => {
  await status(send("/login", "POST", { ...demo, email: "none@example.com" }), 401, "AUTH_FAILED");
  await status(send("/login", "POST", { ...demo, password: 42 }), 401, "AUTH_FAILED");
  await status(send("/login", "POST", { ...demo, password: "wrong" }), 401, "AUTH_FAILED");
  await status(send("/login", "POST", demo), 200);
  await status(send("/logout", "POST"), 401, "AUTH_REQUIRED");
  const account = mock.accounts.get(demo.email)!;
  mock.accounts.set(demo.email, { ...account, deleting: true });
  await status(send("/login", "POST", demo), 401, "AUTH_FAILED");
  mock.deleting = true;
  await status(send("/me", "GET", undefined, true), 401, "AUTH_REQUIRED");
  await status(send("/refresh", "POST"), 401, "AUTH_REQUIRED");
});
it("異常系シナリオで登録・ログイン・Refreshを拒否", async () => {
  vi.stubEnv("VITE_MOCK_SCENARIO", "rate-429");
  await status(send("/signup", "POST", registration), 429, "RATE_LIMITED");
  vi.stubEnv("VITE_MOCK_SCENARIO", "auth-401");
  await status(send("/login", "POST", demo), 401, "AUTH_FAILED");
  vi.stubEnv("VITE_MOCK_SCENARIO", "server-503");
  await status(send("/signup", "POST", registration), 503, "UNAVAILABLE");
  await status(send("/login", "POST", demo), 503, "UNAVAILABLE");
  vi.stubEnv("VITE_MOCK_SCENARIO", "normal");
  await status(send("/login", "POST", demo), 200);
  vi.stubEnv("VITE_MOCK_SCENARIO", "server-503");
  await status(send("/refresh", "POST"), 503, "UNAVAILABLE");
});
it("第2編では認証済みでも退会を許可しない", async () => {
  await status(send("/login", "POST", demo), 200);
  await status(send("/me", "DELETE", { password: demo.password, confirm: true }, true), 404, "NOT_FOUND");
  expect(mock.active).toBe(true);
});

it("第6編の退会は認証・CSRF・確認・パスワードのすべてを検証する", async () => {
  vi.stubEnv("VITE_MOCK_STAGE", "6");
  const body = { password: demo.password, confirm: true };
  await status(send("/me", "DELETE", body, true), 401, "AUTH_REQUIRED");
  await status(send("/login", "POST", demo), 200);
  const account = mock.accounts.get(demo.email)!;
  // 退会フラグがテスト間で共有されないように独立させる。
  mock.accounts.set(demo.email, { ...account });
  await status(send("/me", "DELETE", body, true, false), 403, "CSRF_INVALID");
  await status(send("/me", "DELETE", { ...body, confirm: false }, true), 400, "INVALID_INPUT");
  await status(send("/me", "DELETE", { ...body, password: "" }, true), 400, "INVALID_INPUT");
  await status(send("/me", "DELETE", { ...body, password: "wrong" }, true), 401, "PASSWORD_MISMATCH");
  expect(mock.active).toBe(true); expect(mock.accounts.get(demo.email)?.deleting).not.toBe(true);
  const r = await status(send("/me", "DELETE", body, true), 202);
  expect(await r.json()).toEqual({ status: "deleting" }); expect(mock.accounts.get(demo.email)?.deleting).toBe(true);
  expect(mock.user).toBeNull(); expect(mock.active).toBe(false); expect(storage.size).toBe(0);
  await status(send("/login", "POST", demo), 401, "AUTH_FAILED");
});

it("退会時の破損JSONは400で認証状態を維持する", async () => {
  vi.stubEnv("VITE_MOCK_STAGE", "6"); await status(send("/login", "POST", demo), 200);
  await status(send("/me", "DELETE", undefined, true, true, "{"), 400, "INVALID_INPUT");
  expect(mock.active).toBe(true); expect(mock.user?.id).toBe("1"); expect(mock.accounts.get(demo.email)?.deleting).not.toBe(true);
});
it.each(["missing", "different", "deleting"])("退会開始前に無効になったアカウントを拒否する: %s", async mode => {
  vi.stubEnv("VITE_MOCK_STAGE", "6"); await status(send("/login", "POST", demo), 200);
  const account = mock.accounts.get(demo.email)!;
  if (mode === "missing") mock.accounts.delete(demo.email);
  else if (mode === "different") mock.accounts.set(demo.email, { ...account, user: { ...account.user, id: "9" } });
  else mock.accounts.set(demo.email, { ...account, deleting: true });
  await status(send("/me", "DELETE", { password: demo.password, confirm: true }, true), 401, "AUTH_REQUIRED");
  expect(mock.user?.id).toBe("1"); expect(mock.active).toBe(true);
});
