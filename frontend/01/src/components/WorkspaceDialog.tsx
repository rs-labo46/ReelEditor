import type { ReactNode, RefObject } from "react";

type Props = {
  dialog: RefObject<HTMLDialogElement | null>;
  title: string;
  busy?: boolean;
  onClose?: () => void;
  children: ReactNode;
};

//編集画面から離れず、必要な操作だけをモーダルで表示する。
export default function WorkspaceDialog({
  dialog,
  title,
  busy = false,
  onClose,
  children,
}: Props) {
  return (
    <dialog
      ref={dialog}
      className="workspace-dialog"
      aria-label={title}
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      onClose={onClose}
    >
      <div className="flex items-center justify-between gap-3 border-b border-[#343434] px-4 py-3">
        <h2 className="m-0 text-base font-bold">{title}</h2>
        <button
          type="button"
          aria-label="閉じる"
          disabled={busy}
          onClick={() => dialog.current?.close()}
        >
          ×
        </button>
      </div>
      <div className="workspace-dialog-content">{children}</div>
    </dialog>
  );
}
