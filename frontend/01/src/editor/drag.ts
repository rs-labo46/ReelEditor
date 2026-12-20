// ドラッグ開始時のクリップの位置。
// 座標はタイムライン内の相対位置を使用する。
export type ClipBounds = {
  left: number;
  right: number;
};

// 元の位置を基準に、ドラッグ中の移動先と表示用の移動量を計算する。
// 動かしたクリップの進行方向の端が、
// 隣のクリップの中央に達したら移動先を切り替える。
export function dragPreview(
  bounds: readonly ClipBounds[],
  from: number,
  delta: number,
): { to: number; offset: number; shift: number } {
  const active = bounds[from];
  const first = bounds[0];
  const last = bounds[bounds.length - 1];

  // タイムラインの外へクリップが飛び出さないようにする。
  const offset = Math.max(
    first.left - active.left,
    Math.min(last.right - active.right, delta),
  );

  let to = from;
  let shift = 0;

  // 右方向へのドラッグ
  if (offset > 0) {
    for (let index = from + 1; index < bounds.length; index++) {
      const target = bounds[index];

      // 移動先のクリップの中央を計算する。
      const center = (target.left + target.right) / 2;

      // 中央に達するまでは入れ替えない。
      if (active.right + offset < center) break;

      to = index;
    }

    // 通過したクリップを左へずらす。
    if (to > from) {
      shift = active.left - bounds[from + 1].left;
    }

    // 左方向へのドラッグ
  } else if (offset < 0) {
    for (let index = from - 1; index >= 0; index--) {
      const target = bounds[index];

      // 移動先のクリップの中央を計算する。
      const center = (target.left + target.right) / 2;

      // 中央に達するまでは入れ替えない。
      if (active.left + offset > center) break;

      to = index;
    }

    // 通過したクリップを右へずらす。
    if (to < from) {
      shift = active.right - bounds[from - 1].right;
    }
  }

  return { to, offset, shift };
}
