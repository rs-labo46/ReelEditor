import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { retire } from "../api/authClient";
import { useEditStore } from "../store/edit";
import { useError } from "../hooks/useErrors";

//退会を2段階で確認し、パスワードをサーバーへ送信する。
export default function Retirement({
  onCancel,
  onComplete,
}: {
  onCancel: () => void;
  onComplete: () => void;
}) {
  const [step, setStep] = useState<1 | 2>(1);
  const [password, setPassword] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const { switchErrorHandling } = useError();
  const [error, setError] = useState("");
  const client = useQueryClient();

  //退会APIがリクエストを受理して返した場合だけログイン情報と端末内の編集を破棄する。
  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy || !confirmed || !password) return;
    setBusy(true);
    setError("");
    try {
      await retire(password);
      useEditStore.getState().resetEdit();
      client.removeQueries({ queryKey: ["projects"] });
      client.removeQueries({ queryKey: ["project"] });
      setPassword("");
      onComplete();
    } catch (cause: unknown) {
      setError(
        await switchErrorHandling(cause, "退会を受け付けられませんでした"),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      className="mx-auto my-6 grid w-full max-w-[560px] gap-4 rounded-xl border border-[#773742] bg-[#211419] p-4 text-white sm:p-6"
      aria-label="退会の手続き"
    >
      <div className="text-xs font-bold tracking-wider text-red-200">
        ACCOUNT / WITHDRAWAL
      </div>
      <h2 className="text-xl font-bold">退会の確認（{step} / 2）</h2>
      <p className="rounded-lg border border-red-800 bg-red-950/60 p-3 text-sm leading-relaxed text-red-200">
        退会を受け付けると認証は失効し、プロジェクトと元動画の削除が開始されます。受付後は取り消せません。実ファイルの削除完了には時間がかかります。
      </p>
      {step === 1 ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => setStep(2)}
          className="min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white"
        >
          パスワード確認へ進む
        </button>
      ) : (
        <form onSubmit={(e) => void submit(e)} className="grid gap-4">
          <label className="grid gap-2 text-sm">
            パスワードを再入力
            <input
              required
              type="password"
              autoComplete="current-password"
              maxLength={72}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={busy}
              className="min-h-11 w-full rounded-lg border border-[#65444d] bg-[#150c10] px-3 text-white"
            />
          </label>
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              disabled={busy}
              required
              className="mt-1"
            />
            退会を取り消せず、削除処理が始まることを理解しました
          </label>
          <button
            type="submit"
            className="min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white disabled:opacity-40"
            disabled={!confirmed || !password || busy}
          >
            退会を確定する
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-300">
          {error}
        </p>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={onCancel}
        className="min-h-11 rounded-lg border border-[#754b56] px-4"
      >
        キャンセルして編集へ戻る
      </button>
    </section>
  );
}
