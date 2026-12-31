import { describe, expect, it, test } from 'vitest';
import type { Turn } from '../../src/studio/conversation';
import { clock, onMeter, percent, signed } from '../../src/ui/numbers';
import { Thread } from '../../src/ui/thread';
import { View } from '../../src/ui/view';

const span = (view: View) => [view.from, view.to].map((t) => Math.round(t * 100) / 100);

describe('View', () => {
  it('shows the whole episode and keeps doing so when it grows', () => {
    const view = new View();
    view.setDuration(60);
    view.setDuration(100);
    expect(span(view)).toEqual([0, 100]);
  });

  it('keeps a close look when the episode grows, and stays inside when it shrinks', () => {
    const view = new View();
    view.setDuration(100);
    view.show(50, 80);
    view.setDuration(200);
    expect(span(view)).toEqual([50, 80]);
    view.setDuration(70);
    expect(span(view)).toEqual([40, 70]);
  });

  it('zooms around a moment that keeps its place', () => {
    const view = new View();
    view.setDuration(100);
    view.zoom(0.5, 20);
    expect(span(view)).toEqual([10, 60]);
    view.zoom(0.5, 20);
    expect(span(view)).toEqual([15, 40]);
    view.zoom(100, 20);
    expect(span(view)).toEqual([0, 100]);
  });

  it('comes no closer than four seconds, or the length of a shorter episode', () => {
    const view = new View();
    view.setDuration(100);
    view.zoom(0.0001, 50);
    expect(view.span).toBeCloseTo(4);
    const short = new View();
    short.setDuration(2);
    short.zoom(0.1, 1);
    expect(span(short)).toEqual([0, 2]);
  });

  it('turns the page with the playhead, but not while somebody looks elsewhere', () => {
    const view = new View();
    view.setDuration(100);
    view.show(0, 20);
    view.follow(20.1, 19.9);
    expect(span(view)).toEqual([18.1, 38.1]);
    view.show(60, 80);
    view.follow(20.2, 20.1);
    expect(span(view)).toEqual([60, 80]);
    view.follow(20.2);
    expect(span(view)).toEqual([18.2, 38.2]);
  });
});

describe('Thread', () => {
  const turns: Turn[] = [
    { lane: 0, from: 10, to: 100 },
    { lane: 2, from: 100, to: 150 },
    { lane: 2, from: 190, to: 300 },
    { lane: 1, from: 303, to: 306 },
    { lane: 0, from: 307, to: 400 },
  ];
  const thread = new Thread(turns, (t) => t, 1000);

  it('lies in the lane of whoever has the word', () => {
    expect([20, 85, 115, 170, 250, 350].map((px) => thread.at(px)?.lane)).toEqual([
      0, 0, 2, 2, 2, 0,
    ]);
    expect(thread.at(5)).toBeNull();
  });

  it('is in the middle between the lanes when the word passes on', () => {
    expect(thread.at(100)?.height).toBeCloseTo(1);
    expect(thread.at(307)?.height).toBeCloseTo(0.5);
  });

  it('is one line without gaps or steps', () => {
    const parts = [...thread.flats, ...thread.bends].sort((a, b) => a.from - b.from || a.to - b.to);
    for (let i = 1; i < parts.length; i++) expect(parts[i]!.from).toBeCloseTo(parts[i - 1]!.to);
    for (let px = 11; px < 400; px += 0.1) {
      const step = Math.abs(thread.at(px)!.height - thread.at(px - 0.1)!.height);
      expect(step).toBeLessThan(0.35);
    }
  });

  it('knows where the words end and the silence begins', () => {
    expect(thread.flats[1]).toMatchObject({ lane: 2, spoken: 150, to: 190 });
  });

  it('leaves out what is not visible', () => {
    const part = new Thread(turns, (t) => t - 250, 20);
    expect(part.flats.map((f) => f.lane)).toEqual([2]);
  });
});

test('numbers as people read them', () => {
  expect([0, 59.9, 60, 247, 3847].map(clock)).toEqual(['0:00', '0:59', '1:00', '4:07', '1:04:07']);
  expect([-3.5, 0, 12].map(signed)).toEqual(['\u22123.5', '0', '+12']);
  expect([0, 0.29, 0.999, 1].map(percent)).toEqual(['0 %', '29 %', '99 %', '100 %']);
  expect(
    [1, 10 ** (-6 / 20), 10 ** (-30 / 20), 0].map((p) => Math.round(onMeter(p) * 100) / 100),
  ).toEqual([1, 0.8, 0, 0]);
});
