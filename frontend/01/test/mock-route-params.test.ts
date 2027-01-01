import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { mockHttp } from "../src/mocks/persistence";

type Method = keyof typeof mockHttp;
type Resolver = Parameters<typeof mockHttp.get>[1];
const resolvers = new Map<string, Resolver>();
let state: (typeof import("../src/mocks/state"))["mock"];

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal("location", new URL("http://localhost/"));
  resolvers.clear();
  const { mockHttp: http } = await import("../src/mocks/persistence");
  const methods: Method[] = ["get", "post", "postRead", "put", "patch", "delete"];
  for (const method of methods) {
    const register = http[method];
    vi.spyOn(http, method).mockImplementation((path, resolver) => {
      resolvers.set(`${method} ${path}`, resolver);
      return register(path, resolver);
    });
  }
  ({ mock: state } = await import("../src/mocks/state"));
  state.user = { id: "1", name: "test", email: "test@example.com" };
  state.active = true;
  state.deleting = false;
  await import("../src/mocks/projects");
  await import("../src/mocks/media");
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// ルーターが正常なら通常は文字列になる。ハンドラー境界に異常値が渡った場合の
// 入力拒否を、HTTPルーティングとは分離して実際のresolverで確認する。
const cases: { method: Method; path: string; bad: "projectId" | "sourceId" }[] = [
  { method: "get", path: "/api/projects/:projectId/sources/:sourceId", bad: "sourceId" },
  { method: "post", path: "/api/projects/:projectId/sources/:sourceId/complete", bad: "projectId" },
  { method: "postRead", path: "/api/projects/:projectId/sources/:sourceId/read-url", bad: "sourceId" },
  { method: "put", path: "/api/projects/:projectId/edit", bad: "projectId" },
  { method: "delete", path: "/api/projects/:projectId/sources/:sourceId", bad: "projectId" },
  { method: "put", path: "/__local-storage/:sourceId", bad: "sourceId" },
  { method: "get", path: "/__local-storage/:sourceId", bad: "sourceId" },
  { method: "patch", path: "/api/projects/:projectId", bad: "projectId" },
  { method: "get", path: "/api/projects/:projectId", bad: "projectId" },
  { method: "delete", path: "/api/projects/:projectId", bad: "projectId" },
];
it.each(cases)("不正なルートパラメーターを拒否する: $method $path", async ({ method, path, bad }) => {
  const resolver = resolvers.get(`${method} ${path}`);
  if (!resolver) throw new Error("対象ハンドラーが登録されていません");
  const request = new Request("http://localhost" + path.replace(":projectId", "1").replace(":sourceId", "2"), {
    method: method === "postRead" ? "POST" : method.toUpperCase(),
    headers: { Authorization: `Bearer ${state.access}`, "X-CSRF-Token": state.csrf },
  });
  const before = { projects: state.projects.size, sources: state.sources.size, clips: state.clips.size, nextProject: state.nextProject, nextSource: state.nextSource };
  for (const invalid of [undefined, ["1", "2"]]) {
    const response = await resolver({ request, params: { projectId: "1", sourceId: "2", [bad]: invalid } });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "INVALID_INPUT" });
  }
  expect({ projects: state.projects.size, sources: state.sources.size, clips: state.clips.size, nextProject: state.nextProject, nextSource: state.nextSource }).toEqual(before);
});
