/** חציון נע ברוחב אי-זוגי, עם שיקוף בקצוות. */
export class SlidingMedian {
  private readonly win: Float32Array;

  constructor(readonly width: number) {
    if (width % 2 === 0) throw new Error('median width must be odd');
    this.win = new Float32Array(width);
  }

  run(src: Float32Array, n: number, dst: Float32Array): void {
    const { win, width: k } = this;
    const h = k >> 1;
    const at = (i: number): number => {
      if (i < 0) i = -i;
      if (i >= n) i = 2 * n - 2 - i;
      return src[i < 0 ? 0 : i >= n ? n - 1 : i];
    };
    for (let i = 0; i < k; i++) win[i] = at(i - h);
    win.sort();
    dst[0] = win[h];
    for (let i = 1; i < n; i++) {
      const out = i - h - 1 >= 0 ? src[i - h - 1] : at(i - h - 1);
      const inc = i + h < n ? src[i + h] : at(i + h);
      if (inc !== out) {
        // מוצאים את הערך היוצא ומזיזים רק את מה שביניהם
        let lo = 0;
        let hi = k - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (win[mid] < out) lo = mid + 1;
          else hi = mid;
        }
        let p = lo;
        while (p < k - 1 && win[p + 1] < inc) { win[p] = win[p + 1]; p++; }
        while (p > 0 && win[p - 1] > inc) { win[p] = win[p - 1]; p--; }
        win[p] = inc;
      }
      dst[i] = win[h];
    }
  }
}
