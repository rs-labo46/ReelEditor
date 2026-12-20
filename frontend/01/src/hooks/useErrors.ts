import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../api/errors";
import {
  clearSession,
  csrfToken,
  sessionEpoch,
  sessionRevision,
} from "../auth/session";

function errorMessage(cause: unknown, fallback: string): string {
  // APIが返した確認番号は問い合わせ用。
  if (cause instanceof ApiError && cause.requestId)
    return `${cause.message}（確認番号：${cause.requestId}）`;
  return cause instanceof Error ? cause.message : fallback;
}

// JWTやパスワードなどの認証情報はStateへ保存しない。
// API通信を呼んだ画面からエラーを受け取り、必要な処理と表示文を決める。
export const useError = () => {
  const navigate = useNavigate();
  const client = useQueryClient();

  const switchErrorHandling = async (
    cause: unknown,
    fallback = "処理に失敗しました",
  ): Promise<string> => {
    const message = errorMessage(cause, fallback);
    if (!(cause instanceof ApiError)) return message;
    const session = cause.requestSession;
    if (session && session.epoch !== sessionEpoch())
      return "ログイン状態が変更されました";

    switch (cause.code) {
      case "CSRF_INVALID":
        if (cause.status !== 403 || !session) return message;
        // 拒否された確認値は通信時に破棄済み。元の更新操作は利用者がやり直す。
        try {
          await csrfToken();

          // CSRF取得中にログイン状態が変更されていないか確認する
          if (session.epoch !== sessionEpoch())
            return "ログイン状態が変更されました";
          return `${message}。確認値を更新しました。もう一度操作してください。`;
        } catch (refreshError: unknown) {
          return errorMessage(refreshError, "確認値を取得できませんでした");
        }

      case "AUTH_REQUIRED":
        // 認証付きAPIで現在のセッションが拒否された場合だけログイン画面へ戻す。
        if (cause.status === 401 && session?.authenticated) {
          // 更新前のAccess Tokenへの遅延応答で、新しい認証を消さない。
          if (session.revision !== sessionRevision())
            return "認証情報が更新されました。もう一度操作してください。";
          // Logoutが拒否された場合はCookie・DBの失効を確認できていない。
          // ローカルだけログアウトさせず、利用者に再確認を促す。
          if (session.path === "/logout")
            return `${message}。全端末からのログアウトを確認できません。状態を確認して再操作してください。`;
          clearSession(false);
          client.removeQueries({ queryKey: ["projects"] });
          client.removeQueries({ queryKey: ["project"] });
          void navigate("/login", {
            replace: true,
            state: { sessionExpired: true },
          });
        }
        return message;

      // 退会のパスワード違い、ログイン失敗、回数制限などは元の画面に表示する。
      default:
        return message;
    }
  };

  return { switchErrorHandling };
};
