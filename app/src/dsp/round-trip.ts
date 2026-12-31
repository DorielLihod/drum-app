/** הזמן הארוך ביותר שמחפשים בין נקישה לשמיעה שלה, בשניות */
export const MAX_TRIP = 0.6;

/**
 * כמה זמן, בדגימות, עבר מהרגע שנקישות תוזמנו ועד שהמיקרופון שמע אותן.
 * null כשהן לא נשמעו בבירור, למשל כשהצליל יוצא לאוזניות.
 */
export function roundTrip(heard: Float32Array, clicks: number[], shape: Float32Array, rate: number): number | null {
  const lags = Math.round(MAX_TRIP * rate);
  const total = new Float64Array(lags);
  const each = clicks.map((at) => {
    const score = new Float64Array(lags);
    let sum = 0;
    for (let lag = 0; lag < lags; lag++) {
      let dot = 0;
      for (let i = 0; i < shape.length; i++) dot += shape[i] * (heard[at + lag + i] ?? 0);
      score[lag] = dot * dot;
      sum += score[lag];
    }
    if (sum > 0) for (let i = 0; i < lags; i++) { score[i] *= lags / sum; total[i] += score[i] / clicks.length; }
    return score;
  });
  let top = 0;
  for (let i = 1; i < lags; i++) if (total[i] > total[top]) top = i;
  if (total[top] < 12) return null;
  // ההד בחדר יכול להיות חזק מהצליל הישיר, והוא תמיד מאוחר ממנו
  const early = Math.max(0, top - Math.round(0.012 * rate));
  let first = top;
  for (let i = early; i < top; i++) if (total[i] > 0.5 * total[top]) { first = i; break; }
  while (first + 1 < lags && total[first + 1] > total[first]) first++;
  const near = Math.round(0.004 * rate);
  const agree = each.filter((s) => {
    let peak = 0;
    for (let i = Math.max(0, first - near); i <= Math.min(lags - 1, first + near); i++) peak = Math.max(peak, s[i]);
    return peak > 6;
  });
  return agree.length >= Math.ceil(clicks.length * 0.6) ? first : null;
}
