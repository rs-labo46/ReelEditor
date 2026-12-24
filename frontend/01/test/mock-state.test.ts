import { afterEach, expect, it, vi } from "vitest";
const key = "reeleditor-mock-user";
const user = { id: "12", name: "保存利用者", email: "test@example.com" };
async function load(raw: string | null) {
  vi.resetModules();
  const getItem = vi.fn(() => raw);
  const setItem = vi.fn(); const removeItem = vi.fn();
  vi.stubGlobal("sessionStorage", { getItem, setItem, removeItem });
  return { ...await import("../src/mocks/state"), getItem, setItem, removeItem };
}
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
it.each([null, "", "broken-json", "null", "[]", "3", '{"id":3,"name":"x","email":"x"}', '{"id":"0","name":"x","email":"x"}', '{"id":"1","name":null,"email":"x"}', '{"id":"1","name":"x","email":null}']) ("不正または空のセッションを復元しない: %s", async raw => {
  const { mock } = await load(raw); expect(mock.user).toBeNull(); expect(mock.active).toBe(false);
});
it("有効なセッションだけを復元し、保存と削除を切り替える", async () => {
  const { mock, saveMockSession, getItem, setItem, removeItem } = await load(JSON.stringify({ ...user, token: "not-restored" }));
  expect(getItem).toHaveBeenCalledWith(key); expect(mock.user).toEqual(user); expect(mock.active).toBe(true);
  saveMockSession(); expect(setItem).toHaveBeenCalledWith(key, JSON.stringify(user));
  mock.user = null; saveMockSession(); expect(removeItem).toHaveBeenCalledWith(key);
  mock.user = user; mock.active = false; saveMockSession(); expect(removeItem).toHaveBeenCalledTimes(2);
});
it.each([undefined, "0", "7", "2.5", "bad", "6", "1"])("開発段階を検証する: %s", async stage => {
  vi.stubEnv("VITE_MOCK_STAGE", stage); const { mockStage } = await load(null);
  expect(mockStage()).toBe(stage === "6" ? 6 : 1);
});
it("シナリオ未指定時はnormalを使用する", async () => {
  vi.stubEnv("VITE_MOCK_SCENARIO", undefined); const { scenario } = await import("../src/mocks/errors"); expect(scenario()).toBe("normal");
});
