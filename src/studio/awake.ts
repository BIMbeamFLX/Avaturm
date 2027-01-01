/**
 * Long work has to go on while nobody is there, until the returned function is called. Windows goes
 * to sleep after minutes without a key or the mouse, however busy it is. And Chrome may stop a page
 * that has been out of sight for five minutes, unless it holds a lock.
 */
export function stayAwake(): () => void {
  const { promise, resolve } = Promise.withResolvers<void>();
  // A browser may refuse both. Then somebody has to be there.
  const ignore = () => {};
  navigator.locks.request('avaturm-export', { mode: 'shared' }, () => promise).catch(ignore);
  // The browser takes this one back when the page is out of sight.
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
  };
}
