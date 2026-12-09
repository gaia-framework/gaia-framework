import { describe, expect, it } from 'vitest';
import { readScene, renderScene } from './layerDocument';

describe('editable image layers', () => {
  const source = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 60"><defs><g id="title"><text x="2" fill="#123456">Cove</text></g></defs><g id="poster" transform="scale(2)"><use href="#title"/></g></svg>';

  it('edits instanced text, recolors it and preserves the original transform when moving a layer', () => {
    const scene = readScene(source);
    const title = scene.layers.find(layer => layer.text === 'Cove')!;
    const group = scene.layers.find(layer => layer.label === 'poster')!;
    const svg = renderScene(scene,{[title.index]:{text:'Sea & sky',color:'#223344'},[group.index]:{x:10,y:2}});
    const doc = new DOMParser().parseFromString(svg,'image/svg+xml');
    expect(doc.querySelector('text')?.textContent).toBe('Sea & sky');
    expect(doc.querySelector('text')?.getAttribute('fill')).toBe('#223344');
    expect(doc.getElementById('poster')?.getAttribute('transform')).toBe('translate(10 2) scale(2)');
    expect(renderScene(scene,{})).toContain('Cove');
  });

  it('keeps local graphics and omits external assets and styles from exported documents', () => {
    const scene = readScene(source.replace('<defs>', '<image href="https://example.com/image.png"/><style>@import "theme.css";</style><defs>'));
    const output = renderScene(scene,{});
    expect(output).not.toContain('example.com');
    expect(output).not.toContain('theme.css');
    expect(output).toContain('href="#title"');
  });
});
