import { expect, test } from 'vitest';
import { namesOf } from '../../src/studio/names';

test('leaves out what all file names share', () => {
  expect(
    namesOf([
      'riverside_anna_raw-video-cfr_night shift_0042.mp4',
      'riverside_jonas h_raw-video-cfr_night shift_0042.mp4',
    ]),
  ).toEqual(['Anna', 'Jonas h']);
  expect(namesOf(['anna.webm', 'jonas.webm'])).toEqual(['Anna', 'Jonas']);
});

test('keeps the whole name when the difference alone would say nothing', () => {
  expect(namesOf(['speaker 1.mp4', 'speaker 2.mp4'])).toEqual(['Speaker 1', 'Speaker 2']);
  expect(namesOf(['anna_take-2.webm'])).toEqual(['Anna take 2']);
  expect(namesOf(['anna.webm', 'anna.webm'])).toEqual(['Anna', 'Anna']);
  expect(namesOf(['.mp4'])).toEqual(['.mp4']);
});
