/**
 * While the webcam is on, the trackers of recordings take turns. In Chromium, the pictures of all
 * trackers go through one process: beside six at once, the avatar got 10 pictures per second instead
 * of 25. Locks reach every worker, and the same app in other tabs, too.
 */
const WEBCAM = 'avaturm-webcam';
const TURN = 'avaturm-turn';

/** The trackers of recordings take turns until the returned function is called. */
export function takeTurns(): () => void {
  const { promise, resolve } = Promise.withResolvers<void>();
  // A browser that must not keep cookies refuses locks, too. Then all go on side by side.
  navigator.locks.request(WEBCAM, () => promise).catch(() => {});
  return resolve;
}

/** Do the work now, or when it is its turn. */
export async function inTurn<T>(work: () => Promise<T>): Promise<Awaited<T>> {
  const webcamIsOn = await navigator.locks
    .request(WEBCAM, { mode: 'shared', ifAvailable: true }, (lock) => !lock)
    .catch(() => false);
  return webcamIsOn ? navigator.locks.request(TURN, work) : await work();
}
