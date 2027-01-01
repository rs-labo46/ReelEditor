import { useEditStore } from "../store/edit";
import type { useSaveEdit } from "../hooks/useSaveEdit";

//保存対象プロジェクトと未保存状態を表示する。
export default function Save({
  save,
  blocked,
  onFirstSave,
}: {
  save: ReturnType<typeof useSaveEdit>;
  blocked: boolean;
  onFirstSave?: () => void;
}) {
  const edit = useEditStore((s) => s.edit);
  const pending = edit.revision !== edit.savedRevision;
  const canStart = !save.active && !!onFirstSave && edit.sources.length > 0;
  return (
    <div
      className="studio-save-actions flex shrink-0 flex-wrap items-center gap-2"
      aria-label="編集内容の保存"
    >
      {save.busy && (
        <button type="button" onClick={save.cancel}>
          中断
        </button>
      )}
      <button
        type="button"
        className="btn-primary studio-save-button"
        onClick={
          save.active
            ? () => void save.save()
            : canStart
              ? onFirstSave
              : undefined
        }
        disabled={blocked || save.busy || (save.active ? !pending : !canStart)}
        title={
          !save.active && !canStart
            ? onFirstSave
              ? "保存する動画を選択してください"
              : "プロジェクトを選択してください"
            : undefined
        }
      >
        保存する
      </button>
    </div>
  );
}
