/** 받기에 실패한 조각을 다시 받기 전에 쉬는 시간. */
export const DOREUMI_RETRY_WAIT_MS = 1000;

/** 잠깐 쉰다. 화면이 가려져 있으면 다시 보일 때까지 기다리고, 그만두면(signal) 바로 끝난다. */
function pause(signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); document.removeEventListener('visibilitychange', check); signal.removeEventListener('abort', done); resolve(); };
    const check = () => { if (!document.hidden) done(); };
    const timer = setTimeout(() => { if (document.hidden) document.addEventListener('visibilitychange', check); else done(); }, DOREUMI_RETRY_WAIT_MS);
    signal.addEventListener('abort', done);
  });
}

/**
 * 받기에 실패하면 딱 한 번만 다시 받는다(2026-12-23). 통신이 잠깐 끊겨 조각 하나를 놓치면 도름이가 그 화면 내내 멈춘 그림으로 남았다.
 * 그만둔 뒤(signal · stopped)에는 다시 받지 않고 처음 실패를 그대로 넘긴다.
 */
export async function fetchTwice<T>(load: () => Promise<T>, signal: AbortSignal, stopped: () => boolean = () => false): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (signal.aborted || stopped()) throw error;
    await pause(signal);
    if (signal.aborted || stopped()) throw error;
    return load();
  }
}
