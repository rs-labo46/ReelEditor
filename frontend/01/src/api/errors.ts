import axios from "axios";
import type { ErrorInfo } from "../types/error";

//APIエラーを共通に
export class ApiError extends Error {
  readonly kind: ErrorInfo["kind"];
  readonly status: number | null;
  readonly code: string;
  readonly requestId: string;
  // エラーを受け取るまでに利用者が変わった場合、現在のセッションを保護する。
  requestSession?: {
    epoch: number;
    revision: number;
    path: string;
    authenticated: boolean;
  };

  constructor(info: ErrorInfo, message: string) {
    super(message);
    this.name = "ApiError";
    this.kind = info.kind;
    this.status = info.kind === "HTTP_ERROR" ? info.status : null;
    this.code = info.kind === "HTTP_ERROR" ? info.code : info.kind;
    this.requestId = info.kind === "HTTP_ERROR" ? (info.requestId ?? "") : "";
  }
}

export function requestError(cause: unknown): ApiError {
  if (axios.isCancel(cause))
    return new ApiError({ kind: "CANCELED" }, "通信を中断しました");
  if (axios.isAxiosError(cause)) {
    if (cause.code === "ETIMEDOUT" || cause.code === "ECONNABORTED")
      return new ApiError(
        { kind: "TIMEOUT" },
        "APIの応答がタイムアウトしました",
      );
    if (cause.code === "ERR_NETWORK")
      return new ApiError(
        { kind: "NETWORK_ERROR" },
        "APIへ接続できませんでした",
      );
  }
  return new ApiError(
    { kind: "REQUEST_FAILED" },
    "API通信を完了できませんでした",
  );
}
