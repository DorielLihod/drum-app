/** מחזיק את המסך דלוק בזמן ניגון. הדפדפן משחרר את הנעילה כשעוברים אפליקציה, לכן מבקשים שוב בחזרה. */
export class ScreenLock {
  onunavailable: () => void = () => {};
  private wanted = false;
  private lock: WakeLockSentinel | null = null;

  constructor() {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void this.apply(); });
  }

  set(on: boolean): void {
    this.wanted = on;
    void this.apply();
  }

  private async apply(): Promise<void> {
    if (!this.wanted) {
      const l = this.lock;
      this.lock = null;
      await l?.release().catch(() => {});
      return;
    }
    if ((this.lock && !this.lock.released) || document.visibilityState !== 'visible') return;
    try {
      const l = await navigator.wakeLock.request('screen');
      if (this.wanted) this.lock = l;
      else await l.release();
    } catch {
      this.onunavailable();
    }
  }
}
