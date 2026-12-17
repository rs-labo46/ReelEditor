import { useEffect, useRef, useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import {
  MAX_US,
  MIN_US,
  moveClip,
  removeClip,
  splitClip,
  totalUs,
} from "./edit";

import type { Clip, EditState, LocalSource } from "./types";
import { displaySeconds } from "./display";
import { dragPreview, type ClipBounds } from "./drag";

//1秒を96pxとして表示し、時間目盛りとクリップ幅を一致させる
const PX_PER_SECOND = 96;
const FRAME_COUNT = 7;

type Apply = (fn: (state: EditState) => EditState) => void;

type TimelineProps = {
  edit: EditState;
  selected: string | null;
  positionUs: number;
  blocked: boolean;
  apply: Apply;
  onSelect: (clipId: string, positionUs: number) => void;
  onSeek: (positionUs: number) => void;
  onOpenTool: (tool: "trim" | "crop") => void;
  openTool: "trim" | "crop" | null;
};

//並べ替え中のポインターと移動先を追跡する
type DragGesture = {
  id: string;
  pointerId: number;
  startX: number;
  startY: number;
  from: number;
  moved: boolean;
  trackLeft: number;
  bounds: ClipBounds[];
  clips: readonly Clip[];
};

// ドラッグ中だけ使用する表示用の状態。編集データには保存しない。
type DragPreview = {
  id: string;
  from: number;
  to: number;
  offset: number;
  shift: number;
  clips: readonly Clip[];
};

//シーク操作が完了するか失敗するまで待ち、一定時間で打ち切る
function waitForVideo(
  video: HTMLVideoElement,
  eventName: "loadeddata" | "seeked",
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const clear = () => {
      window.clearTimeout(timer);
      video.removeEventListener(eventName, ready);
      video.removeEventListener("error", failed);
      signal.removeEventListener("abort", aborted);
    };
    const ready = () => {
      clear();
      resolve();
    };
    const failed = () => {
      clear();
      reject(new Error("サムネイルを取得できません"));
    };
    const aborted = () => {
      clear();
      reject(new DOMException("中断", "AbortError"));
    };
    const timer = window.setTimeout(failed, 8000);
    video.addEventListener(eventName, ready, { once: true });
    video.addEventListener("error", failed, { once: true });
    signal.addEventListener("abort", aborted, { once: true });
    if (signal.aborted) aborted();
  });
}

//ファイルの映像をCanvasへ描画し、9:16に近い切り抜きサムネイルを生成する
function captureFrame(video: HTMLVideoElement, clip: Clip): string {
  const canvas = document.createElement("canvas");
  canvas.width = 72;
  canvas.height = 90;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("画像の取得に失敗しました");
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) throw new Error("動画のサイズを確認できません");
  const scale = Math.max(canvas.width / width, canvas.height / height);
  const sourceWidth = Math.min(width, canvas.width / scale);
  const sourceHeight = Math.min(height, canvas.height / scale);
  const left = (width - sourceWidth) * (clip.cropX / 10000);
  const top = (height - sourceHeight) * (clip.cropY / 10000);
  context.drawImage(video, left, top, sourceWidth, sourceHeight, 0, 0, 72, 90);
  return canvas.toDataURL("image/jpeg", 0.64);
}

//クリップから複数のフレームを端末内で抽出してフィルム状に表示する
function ClipFrames({ clip, source }: { clip: Clip; source: LocalSource }) {
  const [frames, setFrames] = useState<string[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "auto";
    video.playsInline = true;
    const create = async () => {
      try {
        const loaded = waitForVideo(video, "loadeddata", controller.signal);
        video.src = source.url;
        video.load();
        await loaded;
        const nextFrames: string[] = [];
        const duration = (clip.endUs - clip.startUs) / 1_000_000;
        const count = Math.max(
          1,
          Math.min(FRAME_COUNT, Math.ceil(duration / 0.8)),
        );
        const origin = Math.max(0, source.info.videoOriginUs) / 1_000_000;
        for (let i = 0; i < count; i++) {
          controller.signal.throwIfAborted();
          const offset = ((i + 0.5) / count) * duration;
          const target = Math.max(
            0,
            Math.min(
              video.duration - 0.04,
              origin + clip.startUs / 1_000_000 + offset,
            ),
          );
          if (Math.abs(video.currentTime - target) > 0.02) {
            const seeked = waitForVideo(video, "seeked", controller.signal);
            video.currentTime = target;
            await seeked;
          }
          nextFrames.push(captureFrame(video, clip));
        }
        if (!controller.signal.aborted) setFrames(nextFrames);
      } catch {
        //動画のプレビューが可能でもサムネイル取得が失敗する環境では代替表示を維持する
      } finally {
        video.removeAttribute("src");
        video.load();
      }
    };
    void create();
    return () => controller.abort();
  }, [clip, source.url, source.info.videoOriginUs]);
  if (!frames.length)
    return (
      <div
        className="studio-clip-frame grid h-[67px] place-items-center bg-[repeating-linear-gradient(90deg,#d6d9de_0px,#d6d9de_47px,#dde1e7_47px,#dde1e7_50px)]"
        aria-hidden="true"
      >
        ▶
      </div>
    );
  return (
    <div
      className="studio-clip-frame flex h-[67px] w-full items-stretch overflow-hidden"
      aria-hidden="true"
    >
      {frames.map((frame, index) => (
        <img
          className="studio-clip-frame pointer-events-none h-[67px] min-w-0 flex-[1_1_0] object-cover"
          src={frame}
          key={index}
          alt=""
          draggable={false}
        />
      ))}
    </div>
  );
}

//再生位置からクリップID・元動画内の分割時刻を求める
function clipAt(
  clips: readonly Clip[],
  positionUs: number,
): { clip: Clip; atUs: number } | null {
  let passed = 0;
  for (const clip of clips) {
    const duration = clip.endUs - clip.startUs;
    if (positionUs < passed + duration) {
      return { clip, atUs: clip.startUs + Math.max(0, positionUs - passed) };
    }
    passed += duration;
  }
  return null;
}

//Instagramリール風のフィルム型タイムラインとクリップ編集ボタンを表示する
export function Timeline({
  edit,
  selected,
  positionUs,
  blocked,
  apply,
  onSelect,
  onSeek,
  onOpenTool,
  openTool,
}: TimelineProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragGesture | null>(null);
  const [dragging, setDragging] = useState<DragPreview | null>(null);
  // ドラッグ中に他の操作で編集内容が変わった場合、古い位置を表示しない。
  const preview = !blocked && dragging?.clips === edit.clips ? dragging : null;
  const [reorderNotice, setReorderNotice] = useState("");
  const total = totalUs(edit.clips);
  const safePosition = Math.max(0, Math.min(total, positionUs));
  const canvasWidth = Math.max(
    450,
    Math.ceil((total / 1_000_000) * PX_PER_SECOND),
  );
  const tickCount = Math.ceil(canvasWidth / PX_PER_SECOND);
  const currentIndex = edit.clips.findIndex((clip) => clip.id === selected);
  const currentClip = currentIndex >= 0 ? edit.clips[currentIndex] : undefined;
  const atCursor = clipAt(edit.clips, safePosition);
  const canSplit =
    !blocked &&
    !!atCursor &&
    atCursor.atUs > atCursor.clip.startUs &&
    atCursor.atUs < atCursor.clip.endUs &&
    edit.clips.length < 3;

  // スクロールによるタイムラインの移動もドラッグ距離に反映する。
  const previewAt = (gesture: DragGesture, clientX: number) => {
    const trackLeft =
      trackRef.current?.getBoundingClientRect().left ?? gesture.trackLeft;
    const delta = clientX - gesture.startX + gesture.trackLeft - trackLeft;
    return dragPreview(gesture.bounds, gesture.from, delta);
  };

  // DOMの順番は変更せず、CSSのtransformでクリップを移動させる。
  const offsetAt = (index: number): number => {
    if (!preview) return 0;
    if (index === preview.from) return preview.offset;
    if (preview.from < index && index <= preview.to) return preview.shift;
    if (preview.to <= index && index < preview.from) return preview.shift;
    return 0;
  };

  //既存のmoveClipを利用し、並べ替え後の先頭位置へ再生位置も合わせる
  const reorder = (id: string, to: number) => {
    const from = edit.clips.findIndex((clip) => clip.id === id);
    if (blocked || from < 0 || to < 0 || to >= edit.clips.length || from === to)
      return;
    const clip = edit.clips[from];
    const nextClips = edit.clips.filter((item) => item.id !== id);
    nextClips.splice(to, 0, clip);
    const nextPosition = totalUs(nextClips.slice(0, to));
    apply((state) => moveClip(state, id, to));
    onSelect(id, nextPosition);
    setReorderNotice(`場面${from + 1}を${to + 1}番目に移動しました`);
  };

  //つまみを押した位置でポインターを捕捉し、タッチでもドラッグ可能にする
  const startDrag = (
    event: ReactPointerEvent<HTMLButtonElement>,
    id: string,
    from: number,
  ) => {
    if (
      blocked ||
      dragRef.current !== null ||
      edit.clips.length < 2 ||
      !event.isPrimary ||
      event.button !== 0
    )
      return;
    const track = trackRef.current;
    if (!track) return;
    // ドラッグ開始時の位置を保存する。移動中のtransformは計測に含めない。
    const trackLeft = track.getBoundingClientRect().left;
    const nodes = track.querySelectorAll<HTMLElement>("[data-clip-index]");
    if (nodes.length !== edit.clips.length) return;
    const bounds = Array.from(nodes, (node) => {
      const rect = node.getBoundingClientRect();
      return { left: rect.left - trackLeft, right: rect.right - trackLeft };
    });
    event.preventDefault();
    dragRef.current = {
      id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      from,
      moved: false,
      trackLeft,
      bounds,
      clips: edit.clips,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  // クリップをポインターに追従させ、周囲をスライドさせる。画面端では横スクロールする。
  const moveDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const gesture = dragRef.current;
    if (
      !gesture ||
      gesture.pointerId !== event.pointerId ||
      blocked ||
      gesture.clips !== edit.clips
    )
      return;
    if (
      !gesture.moved &&
      Math.hypot(
        event.clientX - gesture.startX,
        event.clientY - gesture.startY,
      ) < 8
    )
      return;
    gesture.moved = true;
    const view = scrollRef.current;
    if (view) {
      const rect = view.getBoundingClientRect();
      if (event.clientX < rect.left + 36) view.scrollLeft -= 18;
      else if (event.clientX > rect.right - 36) view.scrollLeft += 18;
    }
    setDragging({
      id: gesture.id,
      from: gesture.from,
      clips: gesture.clips,
      ...previewAt(gesture, event.clientX),
    });
  };

  //指を離した時点で一度だけ並べ替えを確定する
  const finishDrag = (
    event: ReactPointerEvent<HTMLButtonElement>,
    commit: boolean,
  ) => {
    const gesture = dragRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(null);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    // 中断や他の編集による変更があれば、古いドラッグ結果を確定しない。
    if (commit && gesture.moved && !blocked && gesture.clips === edit.clips) {
      reorder(gesture.id, previewAt(gesture, event.clientX).to);
    }
  };

  //キーボードでも同じ並べ替えを利用できるようにする
  const reorderWithKeyboard = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    id: string,
    index: number,
  ) => {
    if (
      dragRef.current ||
      (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
    )
      return;
    event.preventDefault();
    reorder(
      id,
      Math.max(
        0,
        Math.min(
          edit.clips.length - 1,
          index + (event.key === "ArrowLeft" ? -1 : 1),
        ),
      ),
    );
  };

  //再生位置が見えなくなったらタイムラインを水平にスクロールする
  useEffect(() => {
    const element = scrollRef.current;
    if (!element || dragRef.current?.moved) return;
    const cursorX = (safePosition / 1_000_000) * PX_PER_SECOND;
    const margin = 36;
    if (cursorX < element.scrollLeft + margin) {
      element.scrollLeft = Math.max(0, cursorX - margin);
    } else if (cursorX > element.scrollLeft + element.clientWidth - margin) {
      element.scrollLeft = cursorX - element.clientWidth + margin;
    }
  }, [safePosition]);

  //入力時刻をクリップ全体の範囲内に丸めてシークする
  const seekOnRuler = (value: number) =>
    onSeek(Math.max(0, Math.min(total, Math.round(value))));

  return (
    <section
      className="order-2 min-w-0 overflow-hidden rounded-xl border border-[#d6d9de] bg-[#ffffff] md:order-3 md:col-span-2 md:rounded-2xl xl:order-3 xl:col-span-2"
      aria-label="編集タイムライン"
    >
      <div className="studio-timeline-heading flex items-center justify-between gap-3 px-3 pt-[11px] pb-[7px] md:px-4 md:pt-[14px] md:pb-[10px]">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="studio-timeline-overline text-[10px] font-extrabold tracking-[.13em] text-[#525a66] leading-[1.5]">
            TIMELINE
          </span>
          <h3 className="mt-[3px]! mb-0! text-sm! leading-[1.3] font-bold min-[360px]:text-base!">
            クリップ
          </h3>
          <span className="whitespace-nowrap text-[11px] text-[#525a66]">
            {edit.clips.length} / 3 場面
          </span>
        </div>
        <span className="shrink-0 whitespace-nowrap text-[11px] tabular-nums text-[#525a66] min-[360px]:text-xs">
          <b className="font-bold text-[#20242b]">
            {displaySeconds(safePosition)}
          </b>{" "}
          / {displaySeconds(total)} 秒
        </span>
      </div>

      {/* 時間目盛りとサムネイルを横スクロールで編集する */}
      <div
        className="studio-timeline-scroll max-w-full overflow-x-auto overscroll-x-contain px-3 pt-[6px] pb-4 [scrollbar-color:#a1a7b0_transparent] [scrollbar-width:thin] [touch-action:pan-x_pan-y] md:px-[17px]"
        ref={scrollRef}
      >
        <div
          className="studio-timeline-canvas relative min-h-[159px]"
          style={{ width: canvasWidth }}
        >
          <div
            className="studio-timeline-ruler relative h-[37px] border-b border-[#d6d9de] bg-[repeating-linear-gradient(to_right,transparent_0px,transparent_47px,#d6d9de_47px,#d6d9de_48px)]"
            aria-hidden="true"
          >
            {Array.from({ length: tickCount + 1 }, (_, index) => (
              <div
                className="absolute top-0 h-[13px] w-px bg-[#626b77]"
                key={index}
                style={{ left: index * PX_PER_SECOND }}
              >
                <span className="studio-timeline-tick absolute top-[18px] left-1 whitespace-nowrap text-[10px] tabular-nums text-[#525a66]">
                  {index % 3 === 0
                    ? `00:${String(index).padStart(2, "0")}`
                    : ""}
                </span>
              </div>
            ))}
          </div>
          {/* 透明なRange入力でマウス・タッチ・キーボードによる再生位置変更を受け取る */}
          <input
            type="range"
            className="studio-timeline-seek absolute top-0 left-0 z-[4] m-0! h-[36px] cursor-crosshair opacity-0 focus-visible:opacity-15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563eb]"
            aria-label="タイムラインの再生位置"
            aria-valuetext={`${displaySeconds(safePosition)}秒`}
            style={{ width: Math.max(1, (total / 1_000_000) * PX_PER_SECOND) }}
            min="0"
            max={Math.max(total, 1)}
            step="10000"
            value={safePosition}
            disabled={blocked || total === 0}
            onChange={(event) => seekOnRuler(event.currentTarget.valueAsNumber)}
          />

          <div
            ref={trackRef}
            className="studio-clip-track relative mt-[14px] flex h-[93px] items-stretch gap-px"
          >
            {edit.clips.length > 0 ? (
              edit.clips.map((clip, index) => {
                const source = edit.sources.find(
                  (item) => item.localId === clip.sourceId,
                );
                if (!source) return null;
                const startUs = totalUs(edit.clips.slice(0, index));
                const durationUs = clip.endUs - clip.startUs;
                return (
                  <div
                    key={clip.id}
                    data-clip-index={index}
                    className={`relative isolate min-w-0 shrink-0 rounded-[4px] border-2 bg-[#e9ebef] ${selected === clip.id ? "z-[2] border-[#2563eb]" : "border-[#a1a7b0]"} ${preview?.id === clip.id ? "z-[8]! opacity-90 shadow-lg" : preview ? "motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out" : "transition-[opacity,border-color]"}`}
                    style={{
                      width: (durationUs / 1_000_000) * PX_PER_SECOND,
                      // ドラッグ中のみ位置を変える。確定後は通常のDOM順で表示する。
                      transform: preview
                        ? `translateX(${offsetAt(index)}px)`
                        : undefined,
                    }}
                  >
                    <button
                      type="button"
                      className="block! h-full! w-full! overflow-hidden! rounded-[2px]! border-0! bg-transparent! p-0! text-left! text-[#20242b]! focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563eb] disabled:opacity-40!"
                      aria-label={`場面${index + 1}：${source.file.name}、${displaySeconds(durationUs)}秒`}
                      aria-pressed={selected === clip.id}
                      disabled={blocked}
                      onClick={() => onSelect(clip.id, startUs)}
                    >
                      {/* 選択中のクリップは青色の縁とトリムハンドルを表示する */}
                      {selected === clip.id && (
                        <>
                          <span
                            className="pointer-events-none absolute top-0 z-[3] h-full w-2 bg-[#2563eb] after:absolute after:top-[32%] after:left-[3px] after:h-[28%] after:w-[2px] after:rounded-[5px] after:bg-[#ffffff] after:content-[''] left-0 rounded-l-sm"
                            aria-hidden="true"
                          />
                          <span
                            className="pointer-events-none absolute top-0 z-[3] h-full w-2 bg-[#2563eb] after:absolute after:top-[32%] after:left-[3px] after:h-[28%] after:w-[2px] after:rounded-[5px] after:bg-[#ffffff] after:content-[''] right-0 rounded-r-sm"
                            aria-hidden="true"
                          />
                        </>
                      )}
                      <ClipFrames
                        key={`${clip.id}:${clip.startUs}:${clip.endUs}:${clip.cropX}:${clip.cropY}`}
                        clip={clip}
                        source={source}
                      />
                      <span className="flex h-[22px] items-center justify-between gap-[6px] whitespace-nowrap bg-[#f1f3f5] px-[6px] text-[10px] text-[#20242b]">
                        <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">
                          {source.file.name}
                        </span>
                        <b className="text-[10px] font-bold">
                          {displaySeconds(durationUs)}s
                        </b>
                      </span>
                    </button>
                    {/* つまみはボタン外側に配置し、スマホでもタッチドラッグできるようにする */}
                    {edit.clips.length > 1 && (
                      <button
                        type="button"
                        aria-label={`場面${index + 1}をドラッグして並べ替え`}
                        aria-keyshortcuts="ArrowLeft ArrowRight"
                        title="ドラッグして並べ替え（キーボードは左右キー）"
                        disabled={blocked}
                        onPointerDown={(event) =>
                          startDrag(event, clip.id, index)
                        }
                        onPointerMove={moveDrag}
                        onPointerUp={(event) => finishDrag(event, true)}
                        onPointerCancel={(event) => finishDrag(event, false)}
                        onLostPointerCapture={(event) =>
                          finishDrag(event, false)
                        }
                        onKeyDown={(event) =>
                          reorderWithKeyboard(event, clip.id, index)
                        }
                        className="absolute top-[4px] right-[4px] z-[6] grid! size-[40px]! touch-none place-items-center rounded-lg! border! border-[#8a929d]! bg-[#fffffff5]! p-0! text-[22px]! text-[#20242b]! shadow-md! cursor-grab! active:cursor-grabbing! focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563eb] disabled:opacity-40!"
                      >
                        <span aria-hidden="true">⠿</span>
                      </button>
                    )}
                  </div>
                );
              })
            ) : (
              <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-[#a1a7b0] bg-[#f6f7f9] p-3 text-xs text-[#525a66]">
                動画を追加すると、ここに場面が並びます。
              </div>
            )}
          </div>
          <div
            className="studio-playhead pointer-events-none absolute top-[-4px] z-[5] h-[160px] w-[2px] bg-[#334155] shadow-[0_0_4px_#33415540]"
            style={{ left: (safePosition / 1_000_000) * PX_PER_SECOND }}
            aria-hidden="true"
          >
            <span className="absolute top-0 left-[-5px] h-[19px] w-3 rounded-[5px_5px_2px_2px] bg-[#334155]" />
          </div>
        </div>
      </div>

      {/* 使用できる編集操作だけを下部ツールバーに並べる */}
      <div
        className="studio-edit-tools flex max-w-full items-center gap-[6px] overflow-x-auto border-t border-[#d6d9de] px-[9px] pt-2 pb-[5px] [scrollbar-color:#a1a7b0_transparent] [scrollbar-width:thin] md:px-[14px] md:pt-[11px] md:pb-[7px]"
        role="toolbar"
        aria-label="動画の編集操作"
      >
        <button
          className="flex min-h-[56px] min-w-[63px] shrink-0 flex-col items-center justify-center gap-[3px] whitespace-nowrap rounded-[9px]! border-0! bg-transparent! px-[10px]! py-[6px]! text-[11px]! text-[#20242b]! hover:enabled:bg-[#e9ebef]! focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-[#2563eb] disabled:opacity-[.38]!"
          type="button"
          disabled={!canSplit}
          onClick={() => {
            if (!atCursor) return;
            apply((state) =>
              splitClip(
                state,
                atCursor.clip.id,
                atCursor.atUs,
                crypto.randomUUID(),
              ),
            );
          }}
        >
          <span className="text-[21px] leading-[1.1]" aria-hidden="true">
            ✂
          </span>
          <span>分割</span>
        </button>
        <button
          className="flex min-h-[56px] min-w-[63px] shrink-0 flex-col items-center justify-center gap-[3px] whitespace-nowrap rounded-[9px]! border-0! bg-transparent! px-[10px]! py-[6px]! text-[11px]! text-[#20242b]! hover:enabled:bg-[#e9ebef]! focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-[#2563eb] disabled:opacity-[.38]!"
          type="button"
          disabled={blocked || !currentClip}
          onClick={() => {
            if (currentClip)
              apply((state) => removeClip(state, currentClip.id));
          }}
        >
          <span className="text-[21px] leading-[1.1]" aria-hidden="true">
            ▤
          </span>
          <span>削除</span>
        </button>
        <span
          className="mx-[5px] h-[30px] w-px shrink-0 bg-[#a1a7b0]"
          aria-hidden="true"
        />
        <button
          type="button"
          className={`flex min-h-[56px] min-w-[72px] shrink-0 flex-col items-center justify-center gap-1 rounded-[9px]! border-0! px-3! py-2! text-[11px]! text-[#20242b]! focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-[#2563eb] disabled:opacity-40! ${openTool === "trim" ? "bg-[#dde1e7]!" : "bg-transparent! hover:enabled:bg-[#e9ebef]!"}`}
          disabled={blocked || !currentClip}
          aria-pressed={openTool === "trim"}
          onClick={() => onOpenTool("trim")}
        >
          <span aria-hidden="true" className="text-[21px]">
            ▱
          </span>
          <span>切り出し</span>
        </button>
        <button
          type="button"
          className={`flex min-h-[56px] min-w-[72px] shrink-0 flex-col items-center justify-center gap-1 rounded-[9px]! border-0! px-3! py-2! text-[11px]! text-[#20242b]! focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-[#2563eb] disabled:opacity-40! ${openTool === "crop" ? "bg-[#dde1e7]!" : "bg-transparent! hover:enabled:bg-[#e9ebef]!"}`}
          disabled={blocked || !currentClip}
          aria-pressed={openTool === "crop"}
          onClick={() => onOpenTool("crop")}
        >
          <span aria-hidden="true" className="text-[21px]">
            ▣
          </span>
          <span>画面位置</span>
        </button>
      </div>
      <p role="status" aria-live="polite" className="sr-only">
        {reorderNotice}
      </p>
      <p className="studio-timeline-hint px-3 pb-[10px] text-[11px]! text-[#626b77]! md:px-[17px] md:pb-3">
        目盛りで再生位置を移動。⠿をドラッグして並べ替え。
      </p>
      {edit.clips.length > 0 && (total < MIN_US || total > MAX_US) && (
        <p className="mx-[15px]! mt-0! mb-3! rounded-lg bg-[#fff7e6] px-3 py-[9px] text-xs! text-[#854d0e]!">
          完成動画は合計1〜15秒にしてください。
        </p>
      )}
      {edit.clips.some(
        (clip) => clip.endUs - clip.startUs < 1_000_000 / 30,
      ) && (
        <p className="mx-[15px]! mt-0! mb-3! rounded-lg bg-[#fff7e6] px-3 py-[9px] text-xs! text-[#854d0e]!">
          1フレームより短い場面は映像が出ない場合があります。
        </p>
      )}
    </section>
  );
}
