import type { EncodedPacket, EncodedPacketSink } from 'mediabunny';
import { expect, it } from 'vitest';
import { packetsFrom } from '../../src/file/packets';

it('never goes back in a file whose times begin anew', async () => {
  // Ten seconds, and five more that start at zero again. Searches by time know the first part only.
  const all = Array.from(
    { length: 15 },
    (_, i) => ({ timestamp: i % 10, duration: 1, sequenceNumber: i }) as EncodedPacket,
  );
  const sink = {
    getNextPacket: async ({ sequenceNumber }: EncodedPacket) => all[sequenceNumber + 1] ?? null,
    getPacket: async () => all[9],
    getKeyPacket: async (t: number) => all[Math.min(9, Math.floor(t))],
  } as unknown as EncodedPacketSink;
  const seen: EncodedPacket[] = [];
  for await (const packet of packetsFrom(sink, all[0]!)) if (seen.push(packet) > 20) break;
  expect(seen).toEqual(all);
});
