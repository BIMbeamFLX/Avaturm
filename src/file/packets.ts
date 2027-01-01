import type { EncodedPacket, EncodedPacketSink } from 'mediabunny';

/** Seconds between the places that are tried behind a damaged one. */
const STEP = 0.5;

/** The packet of a moment or, where the file is damaged, the first that is found behind it. */
export async function packetAt(
  sink: EncodedPacketSink,
  time: number,
): Promise<EncodedPacket | null> {
  try {
    const packet = (await sink.getKeyPacket(time)) ?? (await sink.getFirstKeyPacket());
    if (packet) return packet;
  } catch (e) {
    onlyDamage(e);
  }
  return packetBehind(sink, time);
}

/**
 * All packets from one on. Where a file is damaged, its reader gives up: an MP4 in fragments seems
 * to end there, MKV and TS throw. A search by time finds what lies behind.
 */
export async function* packetsFrom(
  sink: EncodedPacketSink,
  first: EncodedPacket,
): AsyncGenerator<EncodedPacket> {
  for (let packet: EncodedPacket | null = first; packet; ) {
    yield packet;
    packet =
      (await sink.getNextPacket(packet).catch(onlyDamage)) ??
      (await packetBehind(sink, packet.timestamp + packet.duration, packet.sequenceNumber));
  }
}

/**
 * The first key packet that a search by time finds behind a moment. In the file, too, it comes
 * after a packet: times may begin anew in the middle, and the search would go round in circles.
 */
export async function packetBehind(
  sink: EncodedPacketSink,
  time: number,
  sequenceNumber = -1,
): Promise<EncodedPacket | null> {
  const last = await sink.getPacket(Infinity, { metadataOnly: true }).catch(onlyDamage);
  for (let t = time; last && t < last.timestamp; ) {
    t += STEP;
    const packet = await sink.getKeyPacket(t).catch(onlyDamage);
    if (packet && packet.timestamp > time && packet.sequenceNumber > sequenceNumber) return packet;
  }
  return null;
}

/**
 * Where a file is damaged, its reader throws a plain error. All others, and those of decoders, mean
 * something else.
 */
export function onlyDamage(e: unknown): null {
  if ((e as Error).name !== 'Error') throw e;
  return null;
}
