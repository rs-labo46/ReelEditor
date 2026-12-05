import { ApiError } from "./errors";

export function invalidResponse(message = "API応答が不正です"): ApiError {
  return new ApiError({ kind: "INVALID_RESPONSE" }, message);
}

//APIから受け取った未知の値をオブジェクトとして検証する。
export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

//API応答を検証
export function record(value: unknown): Record<string, unknown> {
  const result = asRecord(value);
  if (result === null) throw invalidResponse();
  return result;
}

//文字列の確認
export function str(value: unknown): string {
  if (typeof value !== "string")
    throw invalidResponse("API応答に不足があります");
  return value;
}

export function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value))
    throw invalidResponse();
  return value;
}

//0以上の整数
export function nat(value: unknown): number {
  const result = integer(value);
  if (result < 0) throw invalidResponse();
  return result;
}

export function nullable<T>(
  value: unknown,
  parse: (value: unknown) => T,
): T | null {
  return value === null ? null : parse(value);
}
