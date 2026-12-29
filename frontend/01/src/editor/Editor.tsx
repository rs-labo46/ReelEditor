import { useId, useState, type ReactNode } from "react";
import { addClip, removeLocalSource, totalUs } from "./edit";
import type { Apply, EditState, EditTool } from "./types";

import { Preview } from "./Preview";
import { displaySeconds } from "./display";
import { Timeline } from "./Timeline";
import { Fields } from "./Fields";

//端末内の素材・9:16プレビュー・タイムライン・編集設定をまとめて表示する
export function Editor({
  edit,
  apply,
  files,
  blocked,
  isSaved,
  actions,
  saveAction,
  feedback,
}: {
  edit: EditState;
  apply: Apply;
  files: (files: File[]) => void;
  blocked: boolean;
  isSaved: boolean;
  actions?: ReactNode;
  saveAction?: ReactNode;
  feedback?: ReactNode;
}) {
  //タイムラインで選択したクリップのIDを保持する
  const [chosen, setChosen] = useState<string | null>(null);
  // スマートフォンでは素材一覧を必要な時だけ開く。PCでは常に表示する。
  const [mediaOpen, setMediaOpen] = useState(false);
  const mediaListId = useId();
  //固定パネルの代わりに、必要な編集ツールだけ開く
  const [tool, setTool] = useState<EditTool | null>(null);
  const selected = edit.clips.some((clip) => clip.id === chosen)
    ? chosen
    : (edit.clips[0]?.id ?? null);
  const current = edit.clips.find((clip) => clip.id === selected);
  const currentSource = edit.sources.find(
    (source) => source.localId === current?.sourceId,
  );
  const total = totalUs(edit.clips);

  //シーク操作のたびにrequestIdを増やしてPreviewへ反映する
  const [seekTo, setSeekTo] = useState({ positionUs: 0, requestId: 0 });
  const [playheadUs, setPlayheadUs] = useState(0);
  const seekPreview = (positionUs: number) => {
    setPlayheadUs(positionUs);
    setSeekTo((prev) => ({ positionUs, requestId: prev.requestId + 1 }));
  };
  const chooseClip = (clipId: string, positionUs: number) => {
    setTool(null);
    setChosen(clipId);
    seekPreview(positionUs);
  };

  return (
    <section
      className="studio-editor box-border w-full min-w-0 rounded-xl border border-[#d6d9de] bg-[#f3f4f6] text-[#20242b] [&_*]:box-border"
      aria-label="リール動画の編集ワークスペース"
    >
      <header className="studio-toolbar" role="group" aria-label="編集メニュー">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="m-0! text-lg! font-extrabold!">リールを編集</h2>
          <span
            className="studio-save-badge"
            aria-label={isSaved ? "編集内容は保存済み" : "編集内容は未保存"}
            data-saved={isSaved}
          >
            ● {isSaved ? "保存済み" : "未保存"}
          </span>
        </div>
        {saveAction && <div className="studio-save-slot">{saveAction}</div>}
        {actions && <div className="studio-actions">{actions}</div>}
      </header>
      {feedback && (
        <div className="studio-feedback" aria-live="polite">
          {feedback}
        </div>
      )}
      <div
        className={`studio-grid ${tool !== null && current && currentSource ? "studio-grid-tools" : ""}`}
      >
        {/* 素材はユーザーの端末内に保持し、ゲストではBackendへ送らない */}
        <aside
          className="studio-media min-w-0 rounded-xl border border-[#d6d9de] bg-[#ffffff] p-3"
          aria-label="動画素材"
          data-expanded={mediaOpen}
        >
          <div className="studio-media-heading flex items-center justify-between gap-[10px]">
            <h3 className="m-0! text-base! font-extrabold!">動画素材</h3>
            <span className="shrink-0 whitespace-nowrap text-[11px] font-bold text-[#525a66]">
              {edit.sources.length} / 3
            </span>
            {edit.sources.length > 0 && (
              <button
                type="button"
                className="studio-media-toggle"
                aria-expanded={mediaOpen}
                aria-controls={mediaListId}
                onClick={() => setMediaOpen((open) => !open)}
              >
                素材一覧 {edit.sources.length}/3
                <span aria-hidden="true">{mediaOpen ? "⌃" : "⌄"}</span>
              </button>
            )}
          </div>
          <p className="studio-media-help mt-[7px]! mb-[10px]! text-xs! text-[#525a66]! md:mb-[14px]!">
            端末内のMP4を追加できます。
          </p>
          <label
            className={`studio-media-picker group flex! min-h-[65px] cursor-pointer! flex-wrap items-center justify-start gap-3 rounded-[14px] border! border-dashed! border-[#8a929d]! bg-[#f6f7f9]! px-3 py-[10px] text-left! text-[#20242b]! focus-within:outline-2 focus-within:outline-offset-[3px] focus-within:outline-[#2563eb] hover:border-[#626b77]! hover:bg-[#e9ebef]! md:min-h-[65px] md:justify-start md:px-3 md:py-[10px] ${blocked || edit.sources.length >= 3 ? "pointer-events-none cursor-not-allowed! opacity-50" : ""}`}
          >
            <span
              className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#334155] text-[22px] font-medium text-white md:h-[38px] md:w-[38px] md:text-[26px]"
              aria-hidden="true"
            >
              ＋
            </span>
            <span className="grid min-w-0 gap-[3px]">
              <strong className="text-[13px] font-bold">動画を追加</strong>
              <small className="whitespace-normal text-[10px]! font-medium text-[#525a66]!">
                MP4 · 最大25MB / 60秒
              </small>
            </span>
            <input
              className="sr-only"
              type="file"
              multiple
              accept=".mp4,video/mp4"
              disabled={blocked || edit.sources.length >= 3}
              aria-label="端末から動画を選択"
              onChange={(event) => {
                const chosenFiles = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                if (chosenFiles.length) {
                  setMediaOpen(true);
                  files(chosenFiles);
                }
              }}
            />
          </label>

          {edit.sources.length > 0 ? (
            <ul
              id={mediaListId}
              className="studio-media-list mt-2! grid list-none gap-0 p-0!"
            >
              {edit.sources.map((source, index) => (
                <li
                  className="grid grid-cols-[34px_minmax(0,1fr)] gap-[8px] border-t border-[#d6d9de] py-2"
                  key={source.localId}
                >
                  <span
                    className="grid size-[34px] place-items-center rounded-[10px] bg-[#e9ebef] text-[11px] font-bold text-[#374151]"
                    aria-hidden="true"
                  >
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <div className="grid min-w-0 gap-[5px]">
                    <strong
                      className="overflow-hidden text-ellipsis whitespace-nowrap text-xs font-bold"
                      title={source.file.name}
                    >
                      {source.file.name}
                    </strong>
                    <small className="text-[11px]! text-[#525a66]!">
                      {displaySeconds(source.info.durationUs)}秒 ·{" "}
                      {source.info.hasAudio ? "音声あり" : "音声なし"}
                    </small>
                    <div className="mt-[3px] flex flex-wrap gap-[7px]">
                      <button
                        className="min-h-[44px] rounded-[11px]! border! border-[#a1a7b0]! bg-[#e9ebef]! px-[10px]! py-2! text-[11px]! text-[#20242b]! hover:enabled:bg-[#dde1e7]! focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-[#2563eb] disabled:opacity-[.38]!"
                        type="button"
                        disabled={blocked || edit.clips.length >= 3}
                        onClick={() => {
                          const id = crypto.randomUUID();
                          apply((state) => addClip(state, source.localId, id));
                          chooseClip(id, total);
                        }}
                      >
                        ＋ 場面に追加
                      </button>
                      <button
                        type="button"
                        className="min-h-[44px] rounded-[11px]! border! border-transparent! bg-transparent! px-[10px]! py-2! text-[11px]! text-[#525a66]! hover:enabled:bg-[#e9ebef]! focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-[#2563eb] disabled:opacity-[.38]!"
                        disabled={blocked}
                        onClick={() => {
                          if (
                            edit.clips.some(
                              (clip) => clip.sourceId === source.localId,
                            ) &&
                            !window.confirm(
                              "この動画を使う場面も編集から外しますか？",
                            )
                          )
                            return;
                          apply((state) =>
                            removeLocalSource(state, source.localId),
                          );
                        }}
                      >
                        外す
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="studio-media-empty px-1 py-6 text-center text-xs! text-[#626b77]!">
              追加した素材はここに表示されます。
            </p>
          )}
        </aside>

        {/* 縦動画を中心に配置し、再生位置をタイムラインと同期する */}
        <div className="studio-preview min-w-0">
          <Preview
            edit={edit}
            selected={selected}
            blocked={blocked}
            seekTo={seekTo}
            onProgress={setPlayheadUs}
          />
        </div>

        {/* 選択時だけ編集フォームを表示し、普段は画面を広く使う */}
        {tool !== null && current && currentSource && (
          <div className="studio-fields min-w-0">
            <Fields
              key={`${current.id}/${current.startUs}/${current.endUs}/${tool}`}
              mode={tool}
              clip={current}
              source={currentSource}
              apply={apply}
              blocked={blocked}
              onClose={() => setTool(null)}
            />
          </div>
        )}

        {/* サムネイル・時間目盛り・再生位置・分割などの編集操作 */}
        <div className="studio-timeline min-w-0">
          <Timeline
            edit={edit}
            selected={selected}
            positionUs={Math.max(0, Math.min(total, playheadUs))}
            blocked={blocked}
            apply={apply}
            onSelect={chooseClip}
            onSeek={seekPreview}
            onOpenTool={(next) =>
              setTool((previous) => (previous === next ? null : next))
            }
            openTool={tool}
          />
        </div>
      </div>
    </section>
  );
}
