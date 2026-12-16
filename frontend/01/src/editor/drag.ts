// ドラッグ開始時のクリップの位置。座標はタイムライン内の相対位置を使用する。
export type ClipBounds = { left: number; right: number };

// 元の位置を基準に、ドラッグ中の移動先と表示用の移動量を計算する。
// 動かしたクリップの端が隣のクリップの中心を越えたら移動先を切り替える。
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

  if (offset > 0) {
    for (let index = from + 1; index < bounds.length; index++) {
      const target = bounds[index];
      // 移動元の右端が移動先の左端に到達したら入れ替える。
      if (active.right + offset < target.left) break;
      to = index;
    }
    // 移動対象の幅と隙間の分だけ、通過したクリップを左へずらす。
    if (to > from) shift = active.left - bounds[from + 1].left;
  } else if (offset < 0) {
    for (let index = from - 1; index >= 0; index--) {
      const target = bounds[index];
      // 移動元の左端が移動先の右端に到達したら入れ替える。
      if (active.left + offset > target.right) break;
      to = index;
    }
    // 左へ移動する場合は、通過したクリップを右へずらす。
    if (to < from) shift = active.right - bounds[from - 1].right;
  }

  return { to, offset, shift };
}
