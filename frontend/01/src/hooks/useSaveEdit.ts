import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getConfig } from "../api/authClient";
import { detail, deleteSource, saveAPI } from "../api/saveClient";
import { loadEdit, saveEdit, sourceID, type Tickets } from "../media/save";
import useStore from "../store";
import { useEditStore } from "../store/edit";
import type { EditState } from "../editor/types";
import { rememberProject, forgetProject } from "./lastProject";
import { ApiError } from "../api/errors";
import { useError } from "./useErrors";

//保存対象プロジェクトと非同期の保存・再編集処理を管理する。
export function useSaveEdit() {
  const userId = useStore((s) => s.user?.id ?? null);
  const replaceEdit = useEditStore((s) => s.replaceEdit);
  const client = useQueryClient();
  const [selected, setSelected] = useState<{
    id: string;
    name: string;
    version: string;
    owner: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const { switchErrorHandling } = useError();
  const [error, setError] = useState("");
  const run = useRef<AbortController | null>(null);
  const tickets = useRef<Tickets>(new Map());
  const active =
    userId !== null && selected?.owner === userId ? selected : null;
  //ログイン状態が切り替わったら、古い認証状態での非同期処理を中断する。
  useEffect(
    () =>
      useStore.subscribe((next, previous) => {
        if (next.user?.id === previous.user?.id) return;
        run.current?.abort();
        tickets.current.clear();
        setSelected(null);
        setNote("");
      }),
    [],
  );

  //認証済みプロジェクトを開き、保存済みの編集データを再取得する。
  const open = async (projectID: string): Promise<void> => {
    if (!userId || run.current) return;
    const abort = new AbortController();
    run.current = abort;
    setBusy(true);
    setError("");
    setNote("保存済みの編集を読み込み中…");
    try {
      const cfg = await getConfig();
      if (!cfg.reads || !cfg.storage_origin)
        throw new Error("再編集機能はまだ利用できません");
      const d = await detail(projectID);
      const next = await loadEdit(saveAPI, d, cfg.storage_origin, abort.signal);
      try {
        abort.signal.throwIfAborted();
        if (useStore.getState().user?.id !== userId)
          throw new Error("ログイン状態が変わりました");
        replaceEdit(next);
      } catch (cause) {
        for (const source of next.sources) URL.revokeObjectURL(source.url);
        throw cause;
      }
      setSelected({
        id: d.project.id,
        name: d.project.name,
        version: d.project.version,
        owner: userId,
      });
      rememberProject(userId, d.project.id);
      setNote("保存済みの編集を開きました");
    } catch (cause: unknown) {
      setNote("");
      if (cause instanceof ApiError && cause.status === 404)
        forgetProject(userId, projectID);
      if (!abort.signal.aborted)
        setError(await switchErrorHandling(cause, "読み込みに失敗しました"));
    } finally {
      if (run.current === abort) run.current = null;
      setBusy(false);
    }
  };

  //元動画の保存と編集データ更新を順番に実行する。
  const save = async (): Promise<void> => {
    if (!active || run.current) return;
    const abort = new AbortController();
    run.current = abort;
    setBusy(true);
    setError("");
    const before: EditState = useEditStore.getState().edit;
    try {
      const cfg = await getConfig();
      if (!cfg.saves || !cfg.storage_origin)
        throw new Error("保存機能はまだ利用できません");
      const d = await detail(active.id);
      if (d.project.version !== active.version)
        throw new Error(
          "プロジェクトが別の操作で更新されています。開き直してください",
        );
      const result = await saveEdit(
        saveAPI,
        before,
        d,
        cfg.storage_origin,
        tickets.current,
        abort.signal,
        setNote,
      );
      abort.signal.throwIfAborted();
      if (useStore.getState().user?.id !== userId)
        throw new Error("ログイン状態が変わりました");
      //編集から外された元動画は、版番号を使って削除受付まで行う。
      const kept = new Set(
        before.sources
          .map((item) => sourceID(active.id, item.localId, tickets.current))
          .filter((id): id is string => id !== null),
      );
      let updatedVersion = result.project.version;
      for (const source of d.sources) {
        if (!kept.has(source.id) && !source.delete_pending) {
          updatedVersion = await deleteSource(
            active.id,
            source.id,
            updatedVersion,
            abort.signal,
          );
        }
      }
      abort.signal.throwIfAborted();
      if (useStore.getState().user?.id !== userId)
        throw new Error("ログイン状態が変わりました");
      const now = useEditStore.getState().edit;
      //保存中に編集が進んだ場合は、保存済み版番号だけを元の編集番号に合わせる。
      replaceEdit({ ...now, savedRevision: before.revision });
      setSelected((p) =>
        p && p.owner === userId ? { ...p, version: updatedVersion } : p,
      );
      await Promise.all([
        client.invalidateQueries({ queryKey: ["projects", userId] }),
        client.invalidateQueries({ queryKey: ["project", userId] }),
      ]);
      setNote("編集内容を保存しました");
    } catch (cause: unknown) {
      if (!abort.signal.aborted)
        setError(await switchErrorHandling(cause, "保存に失敗しました"));
    } finally {
      if (run.current === abort) run.current = null;
      setBusy(false);
    }
  };

  return {
    active,
    busy,
    note,
    error,
    open,
    save,
    cancel: () => run.current?.abort(),
  };
}
