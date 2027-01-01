import { canEncodeAudio, canEncodeVideo, Quality } from 'mediabunny';
import { SAMPLE_RATE } from '../audio/format';
import { FPS } from '../track/clean';

/** Size of the picture. */
export const WIDTH = 1920;
export const HEIGHT = 1080;

/** What is inside each kind of video. AAC is missing in Firefox and in Chromium on Linux. */
const CODECS = {
  webm: { video: 'vp9', audio: 'opus' },
  mp4: { video: 'avc', audio: 'aac' },
} as const;
export type VideoKind = keyof typeof CODECS;

/**
 * How the pictures are encoded. Firefox needs 2.5 times as long without `realtime`. Chromium does
 * not, and this mode allows a browser to leave out pictures. Firefox does not do so.
 */
export const videoConfig = (kind: VideoKind) => ({
  codec: CODECS[kind].video,
  quality: new Quality({ bitrate: 4e6 }),
  latencyMode: /Firefox/.test(navigator.userAgent) ? ('realtime' as const) : ('quality' as const),
});
export const audioConfig = (kind: VideoKind) => ({
  codec: CODECS[kind].audio,
  quality: new Quality({ bitrate: 192e3 }),
});

async function canMake(kind: VideoKind): Promise<boolean> {
  const { codec: video, ...pictures } = videoConfig(kind);
  const { codec: audio, ...sound } = audioConfig(kind);
  const size = { width: WIDTH, height: HEIGHT, frameRate: FPS };
  const stereo = { numberOfChannels: 2, sampleRate: SAMPLE_RATE };
  return (
    (await canEncodeVideo(video, { ...size, ...pictures })) &&
    (await canEncodeAudio(audio, { ...stereo, ...sound }))
  );
}

/** The kinds of video that this browser can make, the one to be preferred first. */
export async function videoKinds(): Promise<VideoKind[]> {
  const kinds = Object.keys(CODECS) as VideoKind[];
  const can = await Promise.all(kinds.map(canMake));
  return kinds.filter((_, i) => can[i]);
}
