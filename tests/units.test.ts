import { afterEach, describe, expect, it } from 'vitest';
import { dist, otherDist, setUnits } from '../src/ui/dom';

describe('dist', () => {
  afterEach(() => setUnits('mi'));

  it('uses miles by default, with feet for short distances', () => {
    expect(dist(15450)).toBe('9.60 mi');
    expect(dist(100)).toBe('330 ft');
    expect(otherDist(15450)).toBe('15.45 km');
  });

  it('switches to km and metres', () => {
    setUnits('km');
    expect(dist(15450)).toBe('15.45 km');
    expect(dist(640)).toBe('640 m');
    expect(otherDist(15450)).toBe('9.60 mi');
  });
});
