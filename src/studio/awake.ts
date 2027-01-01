/**
 * Long work has to go on while nobody looks, until the returned function is called. What is refused
 * here is missing without a word: then somebody has to keep the page in sight.
 */
export function stayAwake(): () => void {
  const { promise, resolve } = Promise.withResolvers<void>();
  const ignore = () => {};
  // Edge and Chrome may stop a page that has been out of sight for minutes, unless it holds a lock.
  navigator.locks.request('avaturm-export', { mode: 'shared' }, () => promise).catch(ignore);
  // On Windows it gets next to nothing of a busy processor, unless it plays. Nobody hears a constant.
  const sound = new AudioContext({ latencyHint: 'playback' });
  const constant = new ConstantSourceNode(sound, { offset: 0.0005 });
  constant.connect(sound.destination);
  constant.start();
  // Windows goes to sleep after minutes without a key or the mouse, however busy it is. The browser
  // takes this lock back when the page is out of sight.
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
