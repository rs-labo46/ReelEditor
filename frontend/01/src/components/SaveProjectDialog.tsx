import { useEffect, useRef, useState, type FormEvent } from "react";
import WorkspaceDialog from "./WorkspaceDialog";

type Props = {
  initialName: string;
  onCancel: () => void;
  onSubmit: (name: string) => void;
};

// 端末内の編集を読み直さず、そのまま新規プロジェクトへ保存する。
export default function SaveProjectDialog({
  initialName,
  onCancel,
  onSubmit,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(initialName);
  const submitted = useRef(false);
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = name.trim();
    if (submitted.current || !value || [...value].length > 50) return;
    submitted.current = true;
    onSubmit(value);
  }

  return (
    <WorkspaceDialog
      dialog={dialog}
      title="新規プロジェクトとして保存"
      onClose={onCancel}
    >
      <form className="grid gap-3" onSubmit={submit}>
        <p>現在の動画と編集内容をそのまま保存します。作り直す必要はありません。</p>
        <label className="grid gap-1.5">
          プロジェクト名
          <input
            required
            maxLength={50}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例：旅行リール"
          />
        </label>
        <small>保存できるプロジェクトは最大2件です。</small>
        <button type="submit" className="btn-primary" disabled={!name.trim()}>
          作成して保存する
        </button>
        <button type="button" onClick={onCancel}>後で保存する</button>
      </form>
    </WorkspaceDialog>
  );
}
