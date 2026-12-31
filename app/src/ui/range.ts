/** מעביר ל-CSS כמה מהסליידר מלא (0 עד 1). אחרי שינוי ערך מהקוד צריך לקרוא לזה, כי אין על כך אירוע. */
export function fillRange(el: HTMLInputElement): void {
  const min = Number(el.min);
  el.style.setProperty('--p', String((Number(el.value) - min) / (Number(el.max) - min)));
}

export function watchRanges(): void {
  for (const el of document.querySelectorAll<HTMLInputElement>('input[type=range]')) {
    el.addEventListener('input', () => fillRange(el));
    fillRange(el);
  }
}
