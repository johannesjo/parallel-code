interface Tween {
  from: number;
  to: number;
  start: number;
  seen: number;
}

export interface Tweens {
  /** Starts a frame at `time` (ms): every value asked for until the next one is eased to then. */
  begin(time: number): void;
  /** `to`, or a value on its way there. A new key starts at `from`, once a first map is drawn. */
  ease(key: string, to: number, from?: number): number;
  /** Forgets what was not asked for this frame: a task that comes back grows in again. */
  sweep(): void;
  /** Whether any value is still on its way. */
  easing(): boolean;
  /** From here on new things arrive eased; what is there when the page opens is not news. */
  open(): void;
}

/**
 * Values on their way to where the layout last put them: a system pushed aside glides
 * there and a new planet grows from nothing, so the eye sees what moved or arrived.
 */
export function createTweens(motion: boolean): Tweens {
  const tweens = new Map<string, Tween>();
  let now = 0;
  let opened = false;
  const eased = ({ from, to, start }: Tween) => {
    if (!motion) return to;
    // 200ms, easing out, like the camera's glide; a newer goal takes over from here.
    const t = Math.min(Math.max((now - start) / 200, 0), 1);
    return t === 1 ? to : from + (to - from) * (1 - (1 - t) ** 3);
  };
  return {
    begin: (time) => (now = time),
    ease(key, to, from = to) {
      let tween = tweens.get(key);
      if (!tween) {
        tween = { from: opened ? from : to, to, start: now, seen: now };
        tweens.set(key, tween);
      } else if (tween.to !== to) Object.assign(tween, { from: eased(tween), to, start: now });
      tween.seen = now;
      return eased(tween);
    },
    sweep() {
      for (const [key, tween] of tweens) if (tween.seen !== now) tweens.delete(key);
    },
    easing: () => [...tweens.values()].some((tween) => eased(tween) !== tween.to),
    open: () => (opened = true),
  };
}
