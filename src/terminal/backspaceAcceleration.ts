/** Scale OS key-repeat events without creating a separate deletion timer. */
export class BackspaceAcceleration {
  private started: number | null = null;

  reset() {
    this.started = null;
  }

  count(event: Pick<KeyboardEvent, "key" | "type" | "repeat" | "isComposing" | "keyCode" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">, enabled: boolean, now = performance.now()): number {
    if (!enabled || event.type !== "keydown" || event.key !== "Backspace"
      || event.isComposing || event.keyCode === 229
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      this.reset();
      return 1;
    }
    if (!event.repeat || this.started === null) {
      this.started = now;
      return 1;
    }
    const held = now - this.started;
    return held >= 2000 ? 10 : held >= 1000 ? 3 : 1;
  }
}
