import { afterEach, expect, it, vi } from "vitest";
import { setupServer } from "msw/node";

let server: ReturnType<typeof setupServer> | undefined;
const base = "http://localhost";

async function start(stage: number) {
  vi.resetModules();
  vi.stubGlobal("location", new URL(`${base}/`));
  vi.stubEnv("VITE_MOCK_STAGE", String(stage));
  const { mock } = await import("../src/mocks/state");
  const { handlers } = await import("../src/mocks/handlers");
  server = setupServer(...handlers);
  server.listen({ onUnhandledFrame: "error" });
  return mock;
}

afterEach(() => {
  server?.close();
  server = undefined;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each([1, 2])(
  "第%i編はプロジェクト・素材APIを未公開にする",
  async (stage) => {
    const mock = await start(stage);
    const config = await fetch(`${base}/api/config`);
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({
      stage,
      min_password: 8,
      storage_origin: "",
      saves: false,
      reads: false,
    });
    const csrf = await fetch(`${base}/api/csrf`);
    expect(csrf.status).toBe(200);
    expect(await csrf.json()).toMatchObject({ csrf_token: mock.csrf });
    expect((await fetch(`${base}/api/me`)).status).toBe(401);

    for (const authenticated of [false, true]) {
      if (authenticated) {
        mock.user = { id: "1", name: "test", email: "test@example.com" };
        mock.active = true;
        mock.deleting = false;
      }
      const headers = {
        "X-CSRF-Token": mock.csrf,
        ...(authenticated ? { Authorization: `Bearer ${mock.access}` } : {}),
      };
      for (const [method, path] of [
        ["GET", "/api/projects"],
        ["POST", "/api/projects"],
        ["GET", "/api/projects/1"],
        ["PATCH", "/api/projects/1"],
        ["DELETE", "/api/projects/1"],
        ["POST", "/api/projects/1/sources"],
        ["GET", "/api/projects/1/sources/1"],
        ["POST", "/api/projects/1/sources/1/complete"],
        ["POST", "/api/projects/1/sources/1/read-url"],
        ["DELETE", "/api/projects/1/sources/1"],
        ["PUT", "/api/projects/1/edit"],
        ["PUT", "/__local-storage/1"],
        ["GET", "/__local-storage/1"],
        ["DELETE", "/api/me"],
      ]) {
        const res = await fetch(base + path, { method, headers });
        expect(res.status, `${method} ${path}`).toBe(404);
        expect(await res.json()).toMatchObject({ code: "NOT_FOUND" });
      }
    }
    expect(mock.projects.size).toBe(0);
    expect(mock.sources.size).toBe(0);
  },
);

it.each([3, 4, 5, 6])("第%i編の公開範囲を維持する", async (stage) => {
  const mock = await start(stage);
  const config = await fetch(`${base}/api/config`);
  expect(config.status).toBe(200);
  expect(await config.json()).toMatchObject({
    stage,
    saves: stage >= 4,
    reads: stage >= 4,
    storage_origin: stage >= 4 ? base : "",
  });
  const list = await fetch(`${base}/api/projects`);
  expect(list.status).toBe(401); // 登録済みだが未認証
  mock.user = { id: "1", name: "test", email: "test@example.com" };
  mock.active = true;
  mock.deleting = false;
  expect(
    (
      await fetch(`${base}/api/projects`, {
        headers: { Authorization: `Bearer ${mock.access}` },
      })
    ).status,
  ).toBe(200);
  const source = await fetch(`${base}/api/projects/1/sources`, {
    method: "POST",
  });
  expect(source.status).toBe(stage >= 4 ? 401 : 404);
});

it("未定義APIは成功扱いせず501を返す", async () => {
  await start(4);
  const response = await fetch(`${base}/api/unknown`);
  expect(response.status).toBe(501);
  expect(await response.json()).toMatchObject({ code: "MOCK_NOT_DEFINED" });
  const storage = await fetch(`${base}/__local-storage/unrecognized/path/extra`);
  expect(storage.status).toBe(501);
  expect(await storage.json()).toMatchObject({ code: "MOCK_NOT_DEFINED" });
});
