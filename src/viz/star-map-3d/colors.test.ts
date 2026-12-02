import { SRGBColorSpace, type Color } from 'three';
import { describe, expect, it } from 'vitest';
import { moonColor, planetColor, projectColor, sunColor } from './colors';

const hsl = (color: Color) => color.getHSL({ h: 0, s: 0, l: 0 }, SRGBColorSpace);
const YELLOW = '#ffd27a';

describe('projectColor', () => {
  it('reads hex, rgb() and hsl()', () => {
    expect(projectColor('#ff0000').getHexString()).toBe('ff0000');
    expect(projectColor('#f00').getHexString()).toBe('ff0000');
    expect(projectColor('rgb(0, 0, 255)').getHexString()).toBe('0000ff');
    expect(projectColor('hsl(120, 100%, 50%)').getHexString()).toBe('00ff00');
  });

  it('falls back to warm yellow for anything else', () => {
    for (const junk of ['url(x)', '', 'banana', 'red; background: url(x)'])
      expect(projectColor(junk).getHexString()).toBe(YELLOW.slice(1));
  });
});

describe('sunColor', () => {
  it('keeps the project hue and deepens a pale colour to a mid tone', () => {
    const sun = hsl(sunColor(projectColor('#ffffaa')));
    expect(sun.h).toBeCloseTo(60 / 360, 1);
    expect(sun.l).toBeCloseTo(0.56, 3);
  });
});

describe('planetColor', () => {
  const blue = projectColor('#3366ff');
  const hue = hsl(blue).h;

  it('stays within a few percent of the project hue for any seed', () => {
    for (const seed of [0, 0.25, 0.5, 0.99])
      expect(Math.abs(hsl(planetColor(blue, seed, 'working')).h - hue)).toBeLessThan(0.05);
  });

  it('differs between neighbours', () => {
    const a = planetColor(blue, 0.1, 'working').getHex();
    expect(planetColor(blue, 0.9, 'working').getHex()).not.toBe(a);
  });

  it('is darker and less saturated when idle', () => {
    const working = hsl(planetColor(blue, 0.3, 'working'));
    const idle = hsl(planetColor(blue, 0.3, 'idle'));
    expect(idle.l).toBeLessThan(working.l);
    expect(idle.s).toBeLessThan(working.s);
  });
});

describe('moonColor', () => {
  it('is near grey', () => {
    expect(hsl(moonColor(projectColor('#ff0000'), 'working')).s).toBeLessThan(0.25);
  });

  it('is darker when idle', () => {
    const red = projectColor('#ff0000');
    expect(hsl(moonColor(red, 'idle')).l).toBeLessThan(hsl(moonColor(red, 'working')).l);
  });
});
