import { useEffect, useRef, useState } from "react";
import { getConfig } from "../api/authClient";
import { detail } from "../api/saveClient";
import { checkEdit } from "../editor/edit";
import type { EditState } from "../editor/types";
import { createPlan } from "../export/plan";
import type { ExportResult } from "../export/types";
import { render } from "../media/render";
import useStore from "../store";
import { useEditStore } from "../store/edit";
import type { useSaveEdit } from "../hooks/useSaveEdit";
import WorkspaceDialog from "./WorkspaceDialog";
import { useError } from "../hooks/useErrors";

type Props = {
  saving: ReturnType<typeof useSaveEdit>;
  disabled: boolean;
};

//完成MP4をブラウザ内で作成し、検証後にダウンロードする。
export default function Export({ saving, disabled }: Props) {
  const userID = useStore((s) => s.user?.id ?? null);
  const edit = useEditStore((s) => s.edit);
  const [mode, setMode] = useState<"export" | "download" | null>(null);
  const busy = mode !== null;
  const [note, setNote] = useState("");
  const [progress, setProgress] = useState(0);
  const { switchErrorHandling } = useError();
  const [error, setError] = useState("");
  const [output, setOutput] = useState<{
    file: ExportResult;
    id: string;
    version: string;
    user: string;
    revision: number;
  } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const fileRef = useRef<ExportResult | null>(null);
  const controller = useRef<AbortController | null>(null);
  // Reactの再描画前にダウンロード操作が重なっても、確認と取得は1回に制限する。
  const downloading = useRef(false);
  const origin = saving.active;
  const activeRef = useRef(origin);
  useEffect(() => {
    activeRef.current = origin;
  }, [origin]);
  const saved =
    edit.savedRevision !== null && edit.revision === edit.savedRevision;

  //不要なObject URLを解放する。
  const clear = () => {
    if (fileRef.current) URL.revokeObjectURL(fileRef.current.url);
    fileRef.current = null;
    setOutput(null);
    setProgress(0);
  };
  useEffect(
    () => () => {
      controller.current?.abort();
      controller.current = null;
      if (fileRef.current) URL.revokeObjectURL(fileRef.current.url);
      fileRef.current = null;
    },
    [],
  );

  //利用者、版番号、保存済み状態が変わっていないことを確認する。
  const checkAccess = async (
    id: string,
    version: string,
    user: string,
  ): Promise<void> => {
    if (useStore.getState().user?.id !== user)
      throw new Error("ログイン状態が変わりました");
    const current = await detail(id, version);
    if (useStore.getState().user?.id !== user)
      throw new Error("ログイン状態が変わりました");
    if (current.project.version !== version)
      throw new Error("保存内容が更新されています。開き直してください");
  };

  //完成MP4を作り、検証してからプレビューへ渡す。
  const exportMP4 = async (): Promise<void> => {
    if (controller.current || busy || disabled || !userID || !origin || !saved)
      return;
    const snapshot: EditState = edit;
    const id = origin.id;
    const version = origin.version;
    const owner = userID;
    const abort = new AbortController();
    controller.current = abort;
    setMode("export");
    setError("");
    setNote("書き出し条件を確認しています…");
    clear();
    try {
      const cfg = await getConfig();
      abort.signal.throwIfAborted();
      if (cfg.stage < 5) throw new Error("書き出し機能はまだ利用できません");
      checkEdit(snapshot, false);
      await checkAccess(id, version, owner);
      abort.signal.throwIfAborted();
      const file = await render(
        createPlan(snapshot),
        origin.name,
        abort.signal,
        (message) => {
          if (!abort.signal.aborted) setNote(message);
        },
        (percent) => {
          if (!abort.signal.aborted && Number.isFinite(percent))
            setProgress((prev) => Math.max(prev, Math.min(98, percent)));
        },
      );
      try {
        abort.signal.throwIfAborted();
        setNote("保存内容と認証状態を最終確認しています…");
        await checkAccess(id, version, owner);
        abort.signal.throwIfAborted();
        const now = useEditStore.getState().edit;
        if (
          !activeRef.current ||
          activeRef.current.id !== id ||
          activeRef.current.version !== version ||
          now.revision !== snapshot.revision ||
          now.savedRevision !== snapshot.revision
        )
          throw new Error("書き出し中に編集内容が変わりました");
        fileRef.current = file;
        setOutput({
          file,
          id,
          version,
          user: owner,
          revision: snapshot.revision,
        });
        setProgress(100);
        setNote("MP4が完成しました。確認してダウンロードしてください");
      } catch (cause) {
        URL.revokeObjectURL(file.url);
        throw cause;
      }
    } catch (cause: unknown) {
      setProgress(0);
      setNote("");
      if (abort.signal.aborted) setError("書き出しを中断しました");
      else setError(await switchErrorHandling(cause, "書き出しに失敗しました"));
    } finally {
      if (controller.current === abort) controller.current = null;
      setMode(null);
    }
  };

  //ダウンロード直前にも同じプロジェクト版を確認する。
  const download = async (): Promise<void> => {
    if (!origin || !userID || !fileRef.current || busy || disabled || downloading.current) return;
    const owner = output;
    if (
      !owner ||
      owner.id !== origin.id ||
      owner.version !== origin.version ||
      owner.user !== userID ||
      owner.revision !== useEditStore.getState().edit.revision
    ) {
      clear();
      setNote("");
      setError(
        "書き出したプロジェクトが変更されました。もう一度作成してください",
      );
      return;
    }
    downloading.current = true;
    setMode("download");
    try {
      await checkAccess(origin.id, origin.version, userID);
      const current = useEditStore.getState().edit;
      if (
        activeRef.current?.id !== owner.id ||
        activeRef.current.version !== owner.version ||
        current.revision !== owner.revision ||
        current.savedRevision !== owner.revision ||
        useStore.getState().user?.id !== owner.user
      )
        throw new Error("保存後に動画をダウンロードしてください");
      const file = fileRef.current;
      if (!file) throw new Error("完成MP4が見つかりません");
      const a = document.createElement("a");
      a.href = file.url;
      a.download = file.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setNote("ダウンロードを開始しました");
    } catch (cause: unknown) {
      clear();
      setNote("");
      setError(
        await switchErrorHandling(cause, "ダウンロードできませんでした"),
      );
    } finally {
      downloading.current = false;
      setMode(null);
    }
  };
  return (
    <>
      <button
        type="button"
        className="btn-primary shrink-0"
        aria-haspopup="dialog"
        disabled={
          busy || disabled || !origin || !saved || edit.clips.length === 0
        }
        title={
          !origin || !saved
            ? "プロジェクトを選択して編集内容を保存してください"
            : undefined
        }
        onClick={() => {
          dialog.current?.showModal();
          void exportMP4();
        }}
      >
        MP4を書き出す
      </button>
      <WorkspaceDialog
        dialog={dialog}
        title="MP4書き出し"
        busy={busy}
        onClose={() => {
          clear();
          setNote("");
          setError("");
        }}
      >
        <div className="grid gap-3">
          <span className="text-xs text-[#525a66]">720 × 1280 / 30fps</span>
          {(mode === "export" || output) && (
            <div className="grid min-w-0 gap-2">
              <div className="flex justify-between gap-2 text-xs text-[#374151]">
                <span>書き出し進捗（目安）</span>
                <span className="tabular-nums font-semibold">
                  {Math.floor(progress)}%
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="MP4書き出し進捗"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.floor(progress)}
                className="h-3 w-full overflow-hidden rounded-full bg-[#e5e7eb]"
              >
                <div
                  className="h-full rounded-full bg-[#334155] transition-[width] duration-300 motion-reduce:transition-none"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          )}
          {mode === "export" && (
            <button type="button" onClick={() => controller.current?.abort()}>
              書き出しを中断
            </button>
          )}
          {note && (
            <p role="status" className="text-xs text-[#374151]">
              {note}
            </p>
          )}
          {error && (
            <p role="alert" className="text-xs text-red-800">
              {error}
            </p>
          )}
          {output &&
            saved &&
            output.revision === edit.revision &&
            output.id === origin?.id &&
            output.version === origin?.version &&
            output.user === userID && (
              <div className="grid gap-3 border-t border-[#d6d9de] pt-4 sm:grid-cols-[1fr_auto]">
                <div className="grid content-start gap-2 text-sm">
                  <strong>書き出し完了</strong>
                  <span>
                    {output.file.width} × {output.file.height} /{" "}
                    {(output.file.durationUs / 1_000_000).toFixed(1)}秒
                  </span>
                  <button
                    type="button"
                    className="min-h-11 rounded-lg btn-primary px-4 font-semibold disabled:opacity-40"
                    disabled={busy || disabled}
                    onClick={() => void download()}
                  >
                    MP4をダウンロード
                  </button>
                  <button
                    type="button"
                    className="min-h-11 rounded-lg border border-[#a1a7b0] px-4"
                    disabled={busy}
                    onClick={() => dialog.current?.close()}
                  >
                    結果を閉じる
                  </button>
                </div>
                <video
                  src={output.file.url}
                  controls
                  playsInline
                  preload="metadata"
                  className="max-h-[360px] w-[180px] max-w-full rounded-lg bg-black object-contain"
                  aria-label="完成したMP4"
                />
              </div>
            )}
        </div>
      </WorkspaceDialog>
    </>
  );
}
