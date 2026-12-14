import assert from 'node:assert/strict';
import fs from 'node:fs';

// Run against the exported master and the edited master, never the isolated product.
// This is a structural test. Also check the actual rendered transition in both players.
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const layers = (data, layer) => {
  const comp = data.assets.find((a) => a.id === layer.refId);
  assert.ok(comp?.layers, 'Unresolved composition ' + layer.nm);
  return comp.layers;
};
function sequence(data) {
  const master = data.layers.find((l) => l.nm === 'Scene_comp');
  assert.ok(master, 'Choose the Render_scene master');
  return layers(data, master)
    .filter((l) => /^Scene_\d+$/.test(l.nm))
    .sort((a, b) => a.ip - b.ip);
}
const price = (data, scene) => scene.find((l) => data.assets.find((a) => a.id === l.refId)?.layers?.some((t) => /\$\s*\d/.test(textOf(t))));
const textOf = (layer) => layer.t?.d?.k?.[0]?.s?.t ?? '';
function checkExit(data, scene, name) {
  const tag = price(data, scene);
  assert.ok(tag, name + ' has no price');
  const controller = scene.find((l) => l.nm === 'MotionLayer');
  assert.ok(controller, name + ' has no motion controller');
  const follows = tag.parent === controller.ind || tag.ks?.p?.a === 1;
  assert.ok(follows, name + ' has a stationary price during the transition');
}

export function winter(beforePath, afterPath) {
  assert.ok(beforePath && afterPath, 'npm run corpus -- winter <before/data.json> <after/data.json>');
  const original = read(beforePath);
  const edited = read(afterPath);
  const old = sequence(original);
  const current = sequence(edited);
  assert.equal(current.length, old.length + 1, 'Append exactly one product');
  assert.equal(edited.fr, original.fr);
  assert.equal(edited.op, original.op, 'The master already contains enough time');
  const timing = (l) => [l.nm, l.ip, l.op, l.st];
  assert.deepEqual(current.slice(0, -1).map(timing), old.map(timing), 'Existing scene timing changed');
  const previous = old.at(-1);
  const stride = previous.ip - old.at(-2).ip;
  const added = current.at(-1);
  assert.deepEqual(
    [added.ip, added.op, added.st],
    [previous.ip + stride, previous.op + stride, previous.st + stride],
    'The new precomp must play its own frame zero',
  );
  assert.ok(!old.some((l) => l.refId === added.refId), 'Product shares an old composition');
  const product = layers(edited, added);
  const texts = product.map(textOf).join(' ');
  assert.match(texts, /vibex\s+deluxe/i);
  assert.match(texts, /france/i);
  const label = price(edited, product);
  assert.ok(label, 'Missing price in new product');
  const tag = layers(edited, label).map(textOf).join(' ');
  assert.match(tag, /\$\s*300\b/);
  assert.doesNotMatch(tag, /[%]|\boff\b/i);
  const shoe = layers(edited, current.at(-2));
  assert.notEqual(price(edited, shoe)?.refId, label.refId, 'The shoe and perfume must not share a price');
  assert.deepEqual(
    layers(edited, price(edited, shoe)).map(textOf),
    layers(original, price(original, layers(original, previous))).map(textOf),
    'Shoe price or discount changed',
  );
  checkExit(edited, product, added.nm);
  checkExit(edited, shoe, previous.nm);
  const shoeTag = price(edited, shoe);
  if (shoeTag.parent !== undefined && !shoeTag.ks.p.a) {
    const parent = shoe.find((l) => l.ind === shoeTag.parent);
    const hold = parent.ks.p.k.find((k) => k.t === 100).s;
    const before = price(original, layers(original, previous)).ks.p.k;
    for (const axis of [0, 1]) {
      const after = shoeTag.ks.p.k[axis] + hold[axis] - parent.ks.a.k[axis];
      assert.ok(Math.abs(after - before[axis]) < 1, 'Changing the price parent moved the price during the hold');
    }
  }
  const newImage = edited.assets.find((a) => a.p && !original.assets.some((o) => o.p === a.p));
  assert.ok(
    newImage && product.some((l) => edited.assets.find((a) => a.id === l.refId)?.layers?.some((child) => child.refId === newImage.id)),
    'Missing new product image',
  );
  console.log('Winter sequence passed. Inspect the outgoing product at frames 440, 448 and 455 and the new product at 486.');
}
