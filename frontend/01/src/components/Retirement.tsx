import { useState, type FormEvent } from "react";
import { useRetirement } from "../hooks/useRetirement";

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
  const { busy, error, submit: retireAccount } = useRetirement(onComplete);

  //退会APIがリクエストを受理して返した場合だけログイン情報と端末内の編集を破棄する。
  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy || !confirmed || !password) return;
    // 退会APIの成功・失敗処理はuseRetirementへ委譲する。
    const ok = await retireAccount(password);
    if (ok) setPassword("");
  };
  return (
    <section
      className="mx-auto my-6 grid w-full max-w-[560px] gap-4 rounded-xl border border-[#e2a4ad] bg-[#ffffff] p-4 text-[#20242b] sm:p-6"
      aria-label="退会の手続き"
    >
      <div className="text-xs font-bold tracking-wider text-red-800">
        ACCOUNT / WITHDRAWAL
      </div>
      <h2 className="text-xl font-bold">退会の確認（{step} / 2）</h2>
      <p className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm leading-relaxed text-red-800">
        プロジェクトと元動画の削除が開始されます。受付後は取り消せません。実ファイルの削除完了には時間がかかります。
      </p>
      {step === 1 ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => setStep(2)}
          className="min-h-11 rounded-lg bg-red-700! border-red-700! px-4 font-semibold text-white! hover:enabled:bg-red-800!"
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
              className="min-h-11 w-full rounded-lg border border-[#a1a7b0] bg-white px-3 text-[#20242b]"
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
            削除処理が始まります
          </label>
          <button
            type="submit"
            className="min-h-11 rounded-lg bg-red-700! border-red-700! px-4 font-semibold text-white! hover:enabled:bg-red-800! disabled:opacity-40"
            disabled={!confirmed || !password || busy}
          >
            退会を確定する
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-800">
          {error}
        </p>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={onCancel}
        className="min-h-11 rounded-lg border border-[#a1a7b0] px-4"
      >
        キャンセルして編集へ戻る
      </button>
    </section>
  );
}
