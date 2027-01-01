import { afterEach, describe, expect, it, vi } from 'vitest';
import { inTurn, takeTurns } from '../../src/track/turns';

const moment = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Three trackers with three pictures each. Resolves with how many were at work at once. */
async function track(): Promise<number> {
  let working = 0;
  let most = 0;
  const look = async () => {
    most = Math.max(most, ++working);
    await moment();
    working--;
  };
  const tracker = async () => {
    for (let i = 0; i < 3; i++) await inTurn(look);
  };
  await Promise.all([tracker(), tracker(), tracker()]);
  return most;
}

afterEach(() => vi.unstubAllGlobals());

// Node has locks from version 24.5 on.
describe.skipIf(!navigator.locks)('turns', () => {
  it('lets one tracker work at a time while the webcam is on, and all of them without it', async () => {
    expect(await track()).toBe(3);
    const end = takeTurns();
    expect(await track()).toBe(1);
    end();
    await moment();
    expect(await track()).toBe(3);
  });

  it('ends at once when the webcam is switched off before it is on', async () => {
    takeTurns()();
    await moment();
    expect(await track()).toBe(3);
  });

  it('hands on the next turn when a tracker fails', async () => {
    const end = takeTurns();
    const fail = async () => {
      throw new Error('The browser lost its graphics driver.');
    };
    await expect(inTurn(fail)).rejects.toThrow('graphics driver');
    expect(await inTurn(async () => 'a face')).toBe('a face');
    end();
  });
});

it('tracks without turns where the browser refuses locks', async () => {
  const request = async () => {
    throw new DOMException('request() is not allowed in this context.', 'SecurityError');
  };
  vi.stubGlobal('navigator', { locks: { request } });
  const end = takeTurns();
  expect(await track()).toBe(3);
  end();
});
