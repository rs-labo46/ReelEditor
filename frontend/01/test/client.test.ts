import { AxiosError, AxiosHeaders, CanceledError } from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getConfig } from "../src/api/authClient";
import axiosApi from "../src/api/axios";
import { http } from "../src/api/client";

const request = vi.spyOn(axiosApi, "request");

function reply(
  status: number,
  data: string,
  headers = new AxiosHeaders(),
): void {
  request.mockResolvedValueOnce({
    status,
    data,
    headers,
    statusText: "",
    config: { headers: new AxiosHeaders() },
  });
}

beforeEach(() => {
  request.mockReset();
});

describe("共通HTTPクライアント", () => {
  it("503のコードと確認番号をサーバーの応答から取り出す", async () => {
    reply(
      503,
      JSON.stringify({
        code: "UNAVAILABLE",
        message: "停止中",
        request_id: "api-1",
      }),
    );
    await expect(http("/config", "GET")).rejects.toMatchObject({
      kind: "HTTP_ERROR",
      status: 503,
      code: "UNAVAILABLE",
      requestId: "api-1",
    });
  });

  it("HTMLのエラー応答でも元のHTTPステータスを保つ", async () => {
    reply(
      503,
      "<h1>Unavailable</h1>",
      new AxiosHeaders({ "x-request-id": "proxy-1" }),
    );
    await expect(http("/config", "GET")).rejects.toMatchObject({
      kind: "HTTP_ERROR",
      status: 503,
      code: "HTTP_ERROR",
      requestId: "proxy-1",
    });
  });

  it("成功応答の壊れたJSONを応答形式エラーとして返す", async () => {
    reply(200, "<h1>OK</h1>");
    await expect(http("/config", "GET")).rejects.toMatchObject({
      kind: "INVALID_RESPONSE",
      status: null,
    });
  });

  it.each([
    [new AxiosError("", "ERR_NETWORK"), "NETWORK_ERROR"],
    [new AxiosError("", "ETIMEDOUT"), "TIMEOUT"],
    [new CanceledError(), "CANCELED"],
  ])("通信失敗を分類する（%s → %s）", async (cause, kind) => {
    request.mockRejectedValueOnce(cause);
    await expect(http("/config", "GET")).rejects.toMatchObject({
      kind,
      status: null,
    });
  });

  it("204の空の応答をJSON解析せず受け付ける", async () => {
    reply(204, "");
    await expect(http("/logout", "POST")).resolves.toBeNull();
  });

  it("第1編でも設定を取得でき、機能の可否をフラグから読み取る", async () => {
    reply(
      200,
      JSON.stringify({ stage: 1, min_password: 8, saves: false, reads: false }),
    );
    await expect(getConfig()).resolves.toMatchObject({
      stage: 1,
      saves: false,
      reads: false,
    });
  });
});

it("204が必須の処理で200が返った場合は成功扱いしない", async () => {
  reply(200, "null");
  await expect(
    http("/logout", "POST", { expectedStatus: 204 }),
  ).rejects.toMatchObject({ kind: "INVALID_RESPONSE" });
});

it.each([
  [new AxiosError("", "ECONNABORTED"), "TIMEOUT"],
  [new AxiosError("", "OTHER"), "REQUEST_FAILED"],
  [new Error("unexpected"), "REQUEST_FAILED"],
])("その他の通信失敗を分類する %#", async (cause, kind) => {
  request.mockRejectedValueOnce(cause);
  await expect(http("/config", "GET")).rejects.toMatchObject({ kind });
});
it("認証付きPOSTのヘッダーと中断通知を渡す", async () => {
  reply(201, '{"ok":true}');
  const body = { name: "test" };
  const signal = new AbortController().signal;
  await expect(http("/projects", "POST", { body, access: "token", csrf: "csrf", signal, expectedStatus: 201 })).resolves.toEqual({ ok: true });
  expect(request).toHaveBeenCalledWith({ url: "/projects", method: "POST", data: body, headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: "Bearer token", "X-CSRF-Token": "csrf" }, signal });
});
it("エラー応答に確認番号がない場合は空文字を返す", async () => {
  reply(400, '{"code":42,"message":false}');
  await expect(http("/config", "GET")).rejects.toMatchObject({ status: 400, code: "HTTP_ERROR", message: "処理に失敗しました", requestId: "" });
});
it("AxiosはHTTP異常応答も共通クライアントへ渡す設定", () => {
  expect(axiosApi.defaults.validateStatus?.(503)).toBe(true);
  expect(axiosApi.defaults.validateStatus?.(200)).toBe(true);
  expect(axiosApi.defaults.withCredentials).toBe(true);
  expect(axiosApi.defaults.baseURL).toBe("/api");
});
