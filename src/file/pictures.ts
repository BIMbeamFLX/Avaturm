import { type InputVideoTrack, VideoSampleSink } from 'mediabunny';

const ON_PROCESSOR = { hardwareAcceleration: 'prefer-software' } as const;

/**
 * The pictures of a video, decoded on the processor if the browser can do that. Graphics cards are
 * no faster here, because every picture has to come back from them, and in Chromium they stand
 * still when several windows use them. HEVC needs them.
 */
export async function openPictures(track: InputVideoTrack): Promise<VideoSampleSink> {
  const config = (await track.getDecoderConfig())!;
  const { supported } = await VideoDecoder.isConfigSupported({ ...config, ...ON_PROCESSOR });
  return new VideoSampleSink(track, supported ? ON_PROCESSOR : {});
}
