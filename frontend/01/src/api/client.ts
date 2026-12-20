import axiosApi from "./axios";
import { ApiError, requestError } from "./errors";
import { asRecord, invalidResponse } from "./parse";
import type { ErrorBody } from "../types/error";

export type Method = "GET" | "POST" | "PATCH" | "DELETE" | "PUT";

export type RequestOptions = {
  body?: object;
  access?: string;
  csrf?: string;
  signal?: AbortSignal;
  expectedStatus?: number;
};

//AxiosによるAPI通信を共通化
export async function http(
  path: string,
  method: Method,
  { body, access, csrf, signal, expectedStatus }: RequestOptions = {},
): Promise<unknown> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (access) headers.Authorization = "Bearer " + access;
  if (csrf) headers["X-CSRF-Token"] = csrf;

  let response;
  try {
    response = await axiosApi.request<string>({
      url: path,
      method,
      data: body,
      headers,
      signal,
    });
  } catch (cause: unknown) {
    throw requestError(cause);
  }

  const success = response.status >= 200 && response.status < 300;
  if (
    success &&
    expectedStatus !== undefined &&
    response.status !== expectedStatus
  )
    throw invalidResponse("APIの処理完了を確認できませんでした");
  if (response.status === 204) return null;
  let data: unknown;
  try {
    data = JSON.parse(response.data);
  } catch {
    if (success) throw invalidResponse("API応答を解析できませんでした");
  }

  if (!success) {
    const payload = asRecord(data);
    const requestId = response.headers["x-request-id"];
    const error: ErrorBody = {
      code: typeof payload?.code === "string" ? payload.code : "HTTP_ERROR",
      message:
        typeof payload?.message === "string"
          ? payload.message
          : "処理に失敗しました",
      request_id:
        typeof payload?.request_id === "string"
          ? payload.request_id
          : typeof requestId === "string"
            ? requestId
            : undefined,
    };
    throw new ApiError(
      {
        kind: "HTTP_ERROR",
        status: response.status,
        code: error.code,
        requestId: error.request_id,
      },
      error.message,
    );
  }
  return data;
}
