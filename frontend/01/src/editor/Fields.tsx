import { useState } from "react";
import { displaySeconds } from "./display";
import { cropRect, seconds, setCrop, toUs, trimClip } from "./edit";
import type { Apply, Clip, EditTool, LocalSource } from "./types";

//切り出しと縦画面位置調整を、選択した操作のときだけ表示する
export function Fields({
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
      className="order-4 min-w-0 rounded-xl border border-[#d6d9de] bg-[#ffffff] p-4 md:col-span-2 md:p-5"
      aria-label={mode === "trim" ? "切り出し設定" : "画面位置設定"}
    >
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="m-0! text-base! font-bold!">
            {mode === "trim" ? "切り出し" : "縦画面に合わせる"}
          </h3>
          <p
            className="mt-1! mb-0! truncate text-xs! text-[#525a66]!"
            title={source.file.name}
          >
            {source.file.name}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="設定を閉じる"
          className="min-h-11 min-w-11 rounded-lg! border! border-[#a1a7b0]! bg-[#e9ebef]! text-lg! text-[#20242b]! focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563eb]"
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
          <p className="m-0! text-xs! text-[#525a66]!">
            元動画 {displaySeconds(info.durationUs)}
            秒。残したい開始と終了を指定。
          </p>
          <div className="grid grid-cols-2 gap-3">
            <label className="grid min-w-0 gap-2 text-xs! text-[#374151]!">
              開始（秒）
              <input
                className="w-full! min-w-0! rounded-lg! border! border-[#a1a7b0]! bg-white! p-3! text-base! text-[#20242b]!"
                value={start}
                onChange={(event) => setStart(event.target.value)}
                inputMode="decimal"
                disabled={blocked}
                required
              />
            </label>
            <label className="grid min-w-0 gap-2 text-xs! text-[#374151]!">
              終了（秒）
              <input
                className="w-full! min-w-0! rounded-lg! border! border-[#a1a7b0]! bg-white! p-3! text-base! text-[#20242b]!"
                value={end}
                onChange={(event) => setEnd(event.target.value)}
                inputMode="decimal"
                disabled={blocked}
                required
              />
            </label>
          </div>
          <button
            className="min-h-11 rounded-lg! border-0! bg-[#334155]! text-sm! font-bold! text-white! disabled:opacity-40!"
            type="submit"
            disabled={blocked}
          >
            切り出しを適用
          </button>
        </form>
      ) : (
        <div className="grid gap-5">
          <p className="m-0! text-xs! text-[#525a66]!">
            縦9:16のプレビューに表示する位置を調整します。
          </p>
          <label className="grid gap-2 text-xs! text-[#374151]!">
            <span className="flex justify-between">
              左右の位置 <span>{Math.round(clip.cropX / 100)}%</span>
            </span>
            <input
              className="w-full! accent-[#2563eb]!"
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
          <label className="grid gap-2 text-xs! text-[#374151]!">
            <span className="flex justify-between">
              上下の位置 <span>{Math.round(clip.cropY / 100)}%</span>
            </span>
            <input
              className="w-full! accent-[#2563eb]!"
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
            <p className="m-0! text-xs! text-[#525a66]!">
              素材を拡大するため、画質が低下する場合があります。
            </p>
          )}
        </div>
      )}
    </section>
  );
}
