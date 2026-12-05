import { useCallback, useState } from "react";
import { ApiError } from "../api/errors";

export function errorMessage(
  cause: unknown,
  fallback = "処理に失敗しました",
): string {
  // APIが返した確認番号は問い合わせ用。
  if (cause instanceof ApiError && cause.requestId)
    return `${cause.message}（確認番号：${cause.requestId}）`;
  return cause instanceof Error ? cause.message : fallback;
}

//エラー表示だけを共通化する。JWTやパスワードなどの認証情報はStateへ保存しない。
export function useError() {
  const [error, setError] = useState("");
  const clearError = useCallback(() => setError(""), []);
  const showError = useCallback(
    (cause: unknown, fallback?: string) =>
      setError(errorMessage(cause, fallback)),
    [],
  );
  return { error, setError, clearError, showError };
}
