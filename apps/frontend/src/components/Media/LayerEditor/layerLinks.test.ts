import { describe, expect, it } from 'vitest';
import { readScene } from './layerDocument';
import { canLink, exportScene, joinLayers, peers, unlinkLayer } from './layerLinks';

const scene = readScene('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g id="lamp"><rect width="10" height="10"/></g><circle id="glow"/><path id="wall"/></svg>');

describe('linked image layers', () => {
  it('links independent layers, extends links, and unlinks without losing their current position', () => {
    const pair = joinLayers(scene,{0:{x:12}},0,2);
    expect(peers(pair,2)).toEqual([0,2]);
    expect(canLink(scene,pair,2,1)).toBe(false);
    const three = joinLayers(scene,pair,2,3);
    expect(peers(three,3)).toEqual([0,2,3]);
    const next = unlinkLayer(three,0);
    expect(next[0]).toEqual({x:12});
    expect(peers(next,2)).toEqual([2,3]);
    expect(peers(unlinkLayer(next,2),3)).toEqual([3]);
  });

  it('exports adjacent layers together and keeps intervening artwork in its original stacking order', () => {
    const adjacent = new DOMParser().parseFromString(exportScene(scene,joinLayers(scene,{},0,2)), 'image/svg+xml');
    expect(adjacent.querySelector('g[data-gaia-link]')?.children).toHaveLength(2);
    const separated = new DOMParser().parseFromString(exportScene(scene,joinLayers(scene,{},0,3)), 'image/svg+xml');
    expect(Array.from(separated.documentElement.children, e=>e.id)).toEqual(['lamp','glow','wall']);
    expect(separated.querySelectorAll('[data-gaia-link]')).toHaveLength(2);
  });
});
