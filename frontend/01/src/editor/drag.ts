// ドラッグ開始時のクリップの位置。
// 座標はタイムライン内の相対位置を使用する。
export type ClipBounds = {
  left: number;
  right: number;
};

// 隣のクリップに少し入った時点で入れ替える。長いクリップでも24pxで反応する。
const SWAP_DISTANCE = 24;

function swapDistance(target: ClipBounds): number {
  return Math.min(SWAP_DISTANCE, (target.right - target.left) / 4);
}

// 元の位置を基準に、ドラッグ中の移動先と表示用の移動量を計算する。
// 進行方向の端が隣のクリップの判定位置に達したら、隙間を作らずに並べる。
export function dragPreview(
  bounds: readonly ClipBounds[],
  from: number,
  delta: number,
): { to: number; offset: number; shift: number } {
  const active = bounds[from];
  const first = bounds[0];
  const last = bounds[bounds.length - 1];

  // タイムラインの外へクリップが飛び出さないようにする。
  const distance = Math.max(
    first.left - active.left,
    Math.min(last.right - active.right, delta),
  );

  let to = from;
  let shift = 0;
  let offset = 0;

  // 右方向へのドラッグ
  if (distance > 0) {
    for (let index = from + 1; index < bounds.length; index++) {
      const target = bounds[index];

      // 隣のクリップに少し入ったら移動先を切り替える。
      if (active.right + distance < target.left + swapDistance(target))
        break;

      to = index;
    }

    // 通過したクリップを左へずらす。
    if (to > from) {
      shift = active.left - bounds[from + 1].left;
      // ドラッグ中も移動先に揃え、途中に大きな空白を作らない。
      offset = bounds[to].right - active.right;
    }

    // 左方向へのドラッグ
  } else if (distance < 0) {
    for (let index = from - 1; index >= 0; index--) {
      const target = bounds[index];

      // 左方向も同じ判定距離で入れ替える。
      if (active.left + distance > target.right - swapDistance(target))
        break;

      to = index;
    }

    // 通過したクリップを右へずらす。
    if (to < from) {
      shift = active.right - bounds[from - 1].right;
      offset = bounds[to].left - active.left;
    }
  }

  return { to, offset, shift };
}

// ドラッグ中は開始時のDOMと座標を一組として使う。
// 必要な要素が欠落していたり、表示された場面数が異なる場合は開始しない。
export type DragGeometry = {
  track: HTMLElement;
  view: HTMLElement;
  trackLeft: number;
  bounds: ClipBounds[];
};

export function measureDrag(
  track: HTMLElement | null,
  view: HTMLElement | null,
  count: number,
): DragGeometry | null {
  if (!track || !view) return null;
  const trackLeft = track.getBoundingClientRect().left;
  const nodes = track.querySelectorAll<HTMLElement>("[data-clip-index]");
  if (nodes.length !== count) return null;
  const bounds = Array.from(nodes, (node) => {
    const rect = node.getBoundingClientRect();
    return { left: rect.left - trackLeft, right: rect.right - trackLeft };
  });
  return { track, view, trackLeft, bounds };
}
