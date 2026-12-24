import { useRef } from "react";
import Projects from "./Projects";
import WorkspaceDialog from "./WorkspaceDialog";

type Props = {
  active: { id: string; name: string } | null;
  blocked: boolean;
  onOpen?: (id: string) => boolean;
};

//編集メニューに現在のプロジェクトを表示し、管理画面は必要時だけ開く。
export default function ProjectMenu({ active, blocked, onOpen }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button
        type="button"
        className="studio-project-button"
        aria-label="プロジェクト管理を開く"
        aria-haspopup="dialog"
        disabled={blocked}
        onClick={() => dialog.current?.showModal()}
      >
        <span aria-hidden="true">▣</span>
        <span className="min-w-0 truncate" title={active?.name}>
          {active?.name ?? "プロジェクト未選択"}
        </span>
        <span aria-hidden="true">⌄</span>
      </button>
      <WorkspaceDialog dialog={dialog} title="プロジェクト管理">
        <Projects
          activeId={active?.id ?? null}
          onOpen={
            onOpen
              ? (id) => {
                  if (onOpen(id)) dialog.current?.close();
                }
              : undefined
          }
        />
      </WorkspaceDialog>
    </>
  );
}
