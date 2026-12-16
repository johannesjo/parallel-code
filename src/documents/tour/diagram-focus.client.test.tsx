import { describe, expect, it } from 'vitest';
import { focusDiagram } from './diagram-focus';

/** A block holding a drawn diagram, shaped as Mermaid draws flowcharts and sequence diagrams. */
function diagramBlock(): HTMLElement {
  const block = document.createElement('div');
  block.innerHTML = `
    <div class="mermaid-block mermaid-rendered">
      <svg>
        <g class="node" id="a"><foreignObject><div><span class="nodeLabel">Client</span></div></foreignObject></g>
        <g class="node" id="b"><text>Auth server</text></g>
        <g class="node" id="c"><text>DB</text></g>
        <g id="actor"><rect class="actor"></rect><text class="actor"><tspan>Queue</tspan></text></g>
      </svg>
    </div>`;
  return block;
}

const focused = (block: HTMLElement) =>
  [...block.querySelectorAll('.docws-tour-focus')].map((el) => el.id);

describe('focusDiagram', () => {
  it('marks the parts a sentence names by their label, whole words only', () => {
    const block = diagramBlock();
    focusDiagram(block, 'The client asks the auth server; the DBA is not involved.');
    expect(focused(block)).toEqual(['a', 'b']);
    expect(block.querySelector('svg')?.classList.contains('docws-tour-focusing')).toBe(true);
  });

  it('matches one-letter labels with their original case', () => {
    const block = diagramBlock();
    const box = block.querySelector('#b text');
    if (!box) throw new Error('Missing test label');
    box.textContent = 'A';
    focusDiagram(block, 'A sends a message.');
    expect(focused(block)).toEqual(['b']);
    focusDiagram(block, 'Send a message.');
    expect(focused(block)).toEqual([]);
  });

  it('finds sequence diagram participants', () => {
    const block = diagramBlock();
    focusDiagram(block, 'Jobs wait in the Queue.');
    expect(focused(block)).toEqual(['actor']);
  });

  it('clears the marks when the text names nothing, or when there is no text', () => {
    const block = diagramBlock();
    focusDiagram(block, 'The client asks.');
    focusDiagram(block, 'Nothing named here.');
    expect(focused(block)).toEqual([]);
    expect(block.querySelector('svg')?.classList.contains('docws-tour-focusing')).toBe(false);
    focusDiagram(block, 'The DB answers.');
    focusDiagram(block, null);
    expect(focused(block)).toEqual([]);
  });

  it('leaves a block without a drawn diagram alone', () => {
    const prose = document.createElement('p');
    prose.textContent = 'Client and server.';
    focusDiagram(prose, 'Client');
    expect(prose.querySelector('.docws-tour-focus')).toBeNull();
  });
});
