/**
 * Long work has to go on while nobody looks, until the returned function is called. What the browser
 * refuses is left out without a message. Somebody then has to keep the page in sight.
 */
export function stayAwake(): () => void {
  const { promise, resolve } = Promise.withResolvers<void>();
  const ignore = () => {};
  // Edge and Chrome may stop a page that has been out of sight for minutes, unless it holds a lock.
  // Shared, so that a second page gets it, too.
  navigator.locks.request('avaturm-export', { mode: 'shared' }, () => promise).catch(ignore);
  // On Windows it gets next to nothing of a busy processor, unless it plays. That counts from -72 dB
  // on, and nobody hears a constant. It also keeps the computer awake.
  const sound = new AudioContext({ latencyHint: 'playback' });
  const constant = new ConstantSourceNode(sound, { offset: 0.0005 });
  constant.connect(sound.destination);
  constant.start();
  // Where there is nothing to play on, this does so. The browser takes it back out of sight.
  const wake = async () => {
    const lock = await navigator.wakeLock?.request('screen').catch(ignore);
    await promise;
    await lock?.release();
  };
  wake();
  document.addEventListener('visibilitychange', wake);
  return () => {
    document.removeEventListener('visibilitychange', wake);
    resolve();
    void sound.close();
  };
}
