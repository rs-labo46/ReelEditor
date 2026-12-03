import { useState } from "react";
import {
  addClip,
  cropRect,
  removeLocalSource,
  seconds,
  setCrop,
  totalUs,
  toUs,
  trimClip,
} from "./edit.ts";

import type { Clip, EditState, LocalSource } from "./types";
import { Preview } from "./Preview";
import { displaySeconds } from "./display.ts";
import { Timeline } from "./Timeline.tsx";

//編集処理を受け取り、検証済みの編集状態をZustandへ反映する関数
type Apply = (fn: (s: EditState) => EditState) => void;

//タイムラインから呼び出せる編集設定の種類
type EditTool = "trim" | "crop";

//切り出しと縦画面位置調整を、選択した操作のときだけ表示する
function Fields({
  mode,
  clip,
  source,
  apply,
  blocked,
  onClose,
}: {
  mode: EditTool;
  clip: Clip;
  source: LocalSource;
  apply: Apply;
  blocked: boolean;
  onClose: () => void;
}) {
  //秒数入力はプレビュー表示用の丸め値ではなく、元の精度を保持する
  const [start, setStart] = useState(seconds(clip.startUs));
  const [end, setEnd] = useState(seconds(clip.endUs));
  const info = source.info;
  const rect = cropRect(
    info.width,
    info.height,
    info.rotation,
    info.sampleAspectRatio.num / info.sampleAspectRatio.den,
    clip.cropX,
    clip.cropY,
  );

  return (
    <section
      className="order-4 min-w-0 rounded-xl border border-[#303030] bg-[#141414] p-4 md:col-span-2 md:p-5"
      aria-label={mode === "trim" ? "切り出し設定" : "画面位置設定"}
    >
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="m-0! text-base! font-bold!">
            {mode === "trim" ? "切り出し" : "縦画面に合わせる"}
          </h3>
          <p
            className="mt-1! mb-0! truncate text-xs! text-[#aaa]!"
            title={source.file.name}
          >
            {source.file.name}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="設定を閉じる"
          className="min-h-11 min-w-11 rounded-lg! border! border-[#444]! bg-[#292929]! text-lg! text-white! focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0095f6]"
        >
          ×
        </button>
      </div>

      {mode === "trim" ? (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            apply((state) => trimClip(state, clip.id, toUs(start), toUs(end)));
          }}
        >
          <p className="m-0! text-xs! text-[#aaa]!">
            元動画 {displaySeconds(info.durationUs)}
            秒。残したい開始と終了を指定。
          </p>
          <div className="grid grid-cols-2 gap-3">
            <label className="grid min-w-0 gap-2 text-xs! text-[#ccc]!">
              開始（秒）
              <input
                className="w-full! min-w-0! rounded-lg! border! border-[#414141]! bg-[#222]! p-3! text-base! text-white!"
                value={start}
                onChange={(event) => setStart(event.target.value)}
                inputMode="decimal"
                disabled={blocked}
                required
              />
            </label>
            <label className="grid min-w-0 gap-2 text-xs! text-[#ccc]!">
              終了（秒）
              <input
                className="w-full! min-w-0! rounded-lg! border! border-[#414141]! bg-[#222]! p-3! text-base! text-white!"
                value={end}
                onChange={(event) => setEnd(event.target.value)}
                inputMode="decimal"
                disabled={blocked}
                required
              />
            </label>
          </div>
          <button
            className="min-h-11 rounded-lg! border-0! bg-[#0095f6]! text-sm! font-bold! text-white! disabled:opacity-40!"
            type="submit"
            disabled={blocked}
          >
            切り出しを適用
          </button>
        </form>
      ) : (
        <div className="grid gap-5">
          <p className="m-0! text-xs! text-[#aaa]!">
            縦9:16のプレビューに表示する位置を調整します。
          </p>
          <label className="grid gap-2 text-xs! text-[#ccc]!">
            <span className="flex justify-between">
              左右の位置 <span>{Math.round(clip.cropX / 100)}%</span>
            </span>
            <input
              className="w-full! accent-[#0095f6]!"
              type="range"
              min="0"
              max="10000"
              step="1"
              value={clip.cropX}
              disabled={blocked || rect.fullW === 720}
              onChange={(event) =>
                apply((state) =>
                  setCrop(
                    state,
                    clip.id,
                    event.target.valueAsNumber,
                    clip.cropY,
                  ),
                )
              }
            />
          </label>
          <label className="grid gap-2 text-xs! text-[#ccc]!">
            <span className="flex justify-between">
              上下の位置 <span>{Math.round(clip.cropY / 100)}%</span>
            </span>
            <input
              className="w-full! accent-[#0095f6]!"
              type="range"
              min="0"
              max="10000"
              step="1"
              value={clip.cropY}
              disabled={blocked || rect.fullH === 1280}
              onChange={(event) =>
                apply((state) =>
                  setCrop(
                    state,
                    clip.id,
                    clip.cropX,
                    event.target.valueAsNumber,
                  ),
                )
              }
            />
          </label>
          {rect.scale > 1 && (
            <p className="m-0! text-xs! text-[#aaa]!">
              素材を拡大するため、画質が低下する場合があります。
            </p>
          )}
        </div>
      )}
    </section>
  );
}

//端末内の素材・9:16プレビュー・タイムライン・編集設定をまとめて表示する
export function Editor({
  edit,
  apply,
  files,
  blocked,
  isSaved,
}: {
  edit: EditState;
  apply: Apply;
  files: (files: File[]) => void;
  blocked: boolean;
  isSaved: boolean;
}) {
  //タイムラインで選択したクリップのIDを保持する
  const [chosen, setChosen] = useState<string | null>(null);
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
      className="box-border w-full min-w-0 overflow-clip rounded-[14px] border border-[#222] bg-[#080808] px-[9px] pt-[11px] pb-[calc(16px+env(safe-area-inset-bottom))] text-[#f9f9f9] sm:rounded-[18px] sm:p-[clamp(12px,2vw,26px)] xl:rounded-[22px] [&_*]:box-border"
      aria-label="リール動画の編集ワークスペース"
    >
      <header className="mb-[12px] flex items-center justify-between gap-3 px-[5px] pt-[3px] md:mb-0 md:px-1 md:pt-0 md:pb-[18px]">
        <div>
          <span className="text-[10px] font-extrabold tracking-[.13em] text-[#929292] leading-[1.5]">
            REEL EDITOR · 9:16
          </span>
          <h2 className="my-[2px]! text-[19px]! font-extrabold! tracking-[-.025em] min-[360px]:text-[21px]! lg:text-[26px]!">
            リールを編集
          </h2>
          <p className="m-0! hidden text-xs! text-[#a8a8a8]! md:block">
            クリップを選んで、短い動画を仕上げましょう。
          </p>
        </div>
        <span
          className="shrink-0 whitespace-nowrap rounded-full border border-[#3d3d3d] bg-[#252525] px-2 py-[5px] text-[10px] text-[#d6d6d6] md:px-[11px] md:py-[7px] md:text-[11px]"
          aria-label={isSaved ? "編集内容は保存済み" : "編集内容は未保存"}
        >
          ● {isSaved ? "保存済み" : "未保存"}
        </span>
      </header>

      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] items-start gap-[10px] md:grid-cols-[minmax(190px,.65fr)_minmax(0,1.35fr)] md:gap-[14px] xl:grid-cols-[minmax(240px,300px)_minmax(0,1fr)]">
        {/* 素材はユーザーの端末内に保持し、ゲストではBackendへ送らない */}
        <aside
          className="order-3 min-w-0 rounded-xl border border-[#303030] bg-[#141414] p-[14px] md:order-1 md:min-h-0 md:rounded-2xl md:p-4 xl:min-h-[340px]"
          aria-label="動画素材"
        >
          <div className="flex items-center justify-between gap-[10px]">
            <h3 className="m-0! text-base! font-extrabold!">動画素材</h3>
            <span className="shrink-0 whitespace-nowrap text-[11px] font-bold text-[#a8a8a8]">
              {edit.sources.length} / 3
            </span>
          </div>
          <p className="mt-[7px]! mb-[10px]! text-xs! text-[#a8a8a8]! md:mb-[14px]!">
            端末内のMP4を追加できます。
          </p>
          <label
            className={`group flex! min-h-[65px] cursor-pointer! flex-wrap items-center justify-start gap-3 rounded-[14px] border! border-dashed! border-[#535353]! bg-[#202020]! px-3 py-[10px] text-left! text-white! focus-within:outline-2 focus-within:outline-offset-[3px] focus-within:outline-[#0095f6] hover:border-[#aaa]! hover:bg-[#262626]! md:min-h-[88px] md:justify-center md:px-3 md:py-[15px] ${blocked || edit.sources.length >= 3 ? "pointer-events-none cursor-not-allowed! opacity-50" : ""}`}
          >
            <span
              className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white text-[22px] font-medium text-[#111] md:h-[38px] md:w-[38px] md:text-[26px]"
              aria-hidden="true"
            >
              ＋
            </span>
            <span className="grid min-w-0 gap-[3px]">
              <strong className="text-[13px] font-bold">動画を追加</strong>
              <small className="whitespace-normal text-[10px]! font-medium text-[#bababa]!">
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
                if (chosenFiles.length) files(chosenFiles);
              }}
            />
          </label>

          {edit.sources.length > 0 ? (
            <ul className="mt-[14px]! grid list-none gap-0 p-0! md:gap-[10px]">
              {edit.sources.map((source, index) => (
                <li
                  className="grid grid-cols-[34px_minmax(0,1fr)] gap-[10px] border-t border-[#2a2a2a] py-3"
                  key={source.localId}
                >
                  <span
                    className="grid size-[34px] place-items-center rounded-[10px] bg-[#303030] text-[11px] font-bold text-[#e7e7e7]"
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
                    <small className="text-[11px]! text-[#a8a8a8]!">
                      {displaySeconds(source.info.durationUs)}秒 ·{" "}
                      {source.info.hasAudio ? "音声あり" : "音声なし"}
                    </small>
                    <div className="mt-[3px] flex flex-wrap gap-[7px]">
                      <button
                        className="min-h-[44px] rounded-[11px]! border! border-[#484848]! bg-[#303030]! px-[10px]! py-2! text-[11px]! text-white! hover:enabled:bg-[#414141]! focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-[#0095f6] disabled:opacity-[.38]!"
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
                        className="min-h-[44px] rounded-[11px]! border! border-transparent! bg-transparent! px-[10px]! py-2! text-[11px]! text-[#bbb]! hover:enabled:bg-[#303030]! focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-[#0095f6] disabled:opacity-[.38]!"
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
            <p className="px-1 py-6 text-center text-xs! text-[#828282]!">
              追加した素材はここに表示されます。
            </p>
          )}
        </aside>

        {/* 縦動画を中心に配置し、再生位置をタイムラインと同期する */}
        <div className="order-1 min-w-0 md:order-2">
          <Preview
            edit={edit}
            selected={selected}
            blocked={blocked}
            seekTo={seekTo}
            onProgress={setPlayheadUs}
          />
        </div>

        {/* サムネイル・時間目盛り・再生位置・分割などの編集操作 */}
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

        {/* 選択時だけ編集フォームを表示し、普段は画面を広く使う */}
        {tool !== null && current && currentSource && (
          <Fields
            key={`${current.id}/${current.startUs}/${current.endUs}/${tool}`}
            mode={tool}
            clip={current}
            source={currentSource}
            apply={apply}
            blocked={blocked}
            onClose={() => setTool(null)}
          />
        )}
      </div>
    </section>
  );
}
