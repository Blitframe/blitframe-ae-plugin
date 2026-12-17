import { describe, expect, it } from 'vitest';
import { layoutNotes, outline } from '../../src/core/blitframe/layout';

const still = (k: unknown) => ({ a: 0, k });
const ks = (p: number[], extra: Record<string, unknown> = {}) => ({
  a: still([0, 0]),
  p: still(p),
  s: still([100, 100]),
  r: still(0),
  o: still(100),
  ...extra,
});
const image = (ind: number, nm: string, p: number[], extra: Record<string, unknown> = {}) => ({
  ty: 2,
  ind,
  nm,
  refId: 'img',
  ip: 0,
  op: 90,
  ks: ks(p),
  ...extra,
});
const comp = (layers: unknown[], w = 1000, h = 1000) => ({
  nm: 'Sale',
  w,
  h,
  fr: 30,
  ip: 0,
  op: 90,
  assets: [
    { id: 'img', u: 'images/', p: 'bottle.png', w: 200, h: 200 },
    {
      id: 'scene_1',
      nm: 'Scene 1',
      layers: [
        {
          ty: 5,
          ind: 1,
          nm: 'Headline',
          ip: 0,
          op: 60,
          ks: ks([100, 100]),
          t: { d: { k: [{ t: 0, s: { t: 'Summer Sale', f: 'Inter-Bold', s: 80 } }] } },
        },
      ],
    },
  ],
  layers,
});
const scene = { ty: 0, ind: 9, nm: 'Scene', refId: 'scene_1', w: 1000, h: 1000, ip: 0, op: 60, ks: ks([0, 0]) };

describe('outline', () => {
  it('lists every composition and layer with its text, file, place and timing', () => {
    const text = outline(comp([image(1, 'Bottle', [400, 300]), scene]));
    expect(text).toContain('1000x1000');
    expect(text).toMatch(/Bottle.*0-90.*400,300.*images\/bottle\.png.*200x200/);
    expect(text).toMatch(/Headline.*Summer Sale.*Inter-Bold/);
    expect(text).toMatch(/Scene.*scene_1/);
  });

  it('shows where an animated value starts and ends', () => {
    const moving = image(1, 'Bottle', [0, 0]);
    moving.ks.p = {
      a: 1,
      k: [
        { t: 0, s: [-300, 300] },
        { t: 20, s: [400, 300] },
      ],
    } as never;
    expect(outline(comp([moving]))).toMatch(/-300,300.*400,300.*0-20/);
  });
});

describe('layout notes', () => {
  const before = comp([image(1, 'Bottle', [100, 100]), image(2, 'Badge', [600, 600])]);

  it('says nothing when the layout did not change', () => {
    expect(layoutNotes(before, before)).toEqual([]);
  });

  it('names a layer that left the frame', () => {
    const notes = layoutNotes(before, comp([image(1, 'Bottle', [100, 100]), image(2, 'Badge', [1500, 600])]));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('Badge');
  });

  it('names a layer that no longer fits inside a new frame size', () => {
    const notes = layoutNotes(before, comp([image(1, 'Bottle', [100, 100]), image(2, 'Badge', [600, 600])], 700, 1000));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('Badge');
  });

  it('names two layers that began to overlap', () => {
    const notes = layoutNotes(before, comp([image(1, 'Bottle', [100, 100]), image(2, 'Badge', [200, 200])]));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/Bottle.*Badge|Badge.*Bottle/);
  });

  it('leaves alone a layer that enters from outside the frame as it did before', () => {
    const entering = () => {
      const layer = image(1, 'Bottle', [0, 0]);
      layer.ks.p = {
        a: 1,
        k: [
          { t: 0, s: [-400, 100] },
          { t: 20, s: [100, 100] },
        ],
      } as never;
      return comp([layer]);
    };
    expect(layoutNotes(entering(), entering())).toEqual([]);
  });

  it('follows a parent that moved its child out of the frame', () => {
    const child = (parentAt: number[]) =>
      comp([image(1, 'Bottle', [100, 100], { parent: 2 }), { ty: 3, ind: 2, nm: 'Controller', ip: 0, op: 90, ks: ks(parentAt) }]);
    const notes = layoutNotes(child([0, 0]), child([2000, 0]));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('Bottle');
  });

  it('survives a file that is not a composition', () => {
    expect(layoutNotes(before, { layers: 'x' })).toEqual([]);
    expect(outline(null)).toBe('');
  });

  it('follows a layer by its name when a new layer shifts every ind', () => {
    const before = comp([image(1, 'Bottle', [100, 100]), image(2, 'Label', [150, 150]), image(3, 'Logo', [700, 700])]);
    const after = comp([image(1, 'Badge', [450, 450]), image(2, 'Bottle', [100, 100]), image(3, 'Label', [150, 150]), image(4, 'Logo', [700, 700])]);
    expect(layoutNotes(before, after)).toEqual([]);
  });

  it('keeps layers that share a name paired by their place in the stack', () => {
    const file = comp([image(1, 'Shape', [100, 100]), image(2, 'Shape', [-900, -900])]);
    expect(layoutNotes(file, file)).toEqual([]);
  });
});
