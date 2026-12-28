import { describe, expect, it } from 'vitest';
import appCss from '../app.css?raw';

/** The least height of a control, in px (ADR 0095). */
const TARGET = 44;

/** Controls that may be smaller, as `file: selector`, because something larger takes the tap. */
const EXCEPTIONS = [
  // A label of 44 px or more holds the checkbox.
  'screens/TileForm.svelte: .pin input',
  "screens/Dashboard.svelte: .reorder input[type='checkbox']",
];

const sources: Record<string, string> = {
  'app.css': appCss,
  ...import.meta.glob<string>('../**/*.svelte', { query: '?raw', import: 'default', eager: true }),
  ...import.meta.glob<string>('../../../connectors/*/app/**/*.svelte', {
    query: '?raw',
    import: 'default',
    eager: true,
  }),
};

/** Classes that a file puts on its own `<button>`s and links drawn as buttons. */
function controlClasses(markup: string): Set<string> {
  const found = new Set(['btn', 'icon-btn']);
  for (const [, tag, attrs] of markup.matchAll(/<(button|a)\b([^]*?)(?<!=)>/g)) {
    // `class="a b"`, or the quoted names and keys of `class={['a', { b: on }]}`.
    const written = /\bclass=(?:"([^"]*)"|\{([^]*?)\}(?=\s|$))/.exec(attrs);
    const names: string[] = (written?.[1] ?? written?.[2] ?? '').match(/[a-z][\w-]*/g) ?? [];
    if (tag === 'button' || names.includes('btn')) for (const n of names) found.add(n);
  }
  // `small` and `muted` are text helpers of app.css, put on anything.
  for (const n of ['small', 'muted', 'grow', 'row']) found.delete(n);
  return found;
}

/** Selectors of controls given a height under the target, in one file. */
function tooSmall(source: string): string[] {
  const style = /<style[^>]*>([^]*)<\/style>/.exec(source);
  const css = (style ? style[1] : source).replace(/\/\*[^]*?\*\//g, '');
  const classes = controlClasses(style ? source.slice(0, style.index) : '');
  const isControl = (selector: string) => {
    if (/::/.test(selector)) return false;
    const last =
      selector
        .trim()
        .split(/[\s>+~]+/)
        .pop() ?? '';
    return (
      /^(button|input|select|textarea)\b/.test(last) || [...last.matchAll(/\.([\w-]+)/g)].some((m) => classes.has(m[1]))
    );
  };
  const out: string[] = [];
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const heights = [...body.matchAll(/(?:^|[;\s])(?:min-)?height:\s*([\d.]+)px/g)].map((m) => Number(m[1]));
    if (!heights.length || Math.max(...heights) >= TARGET) continue;
    out.push(
      ...selectors
        .split(',')
        .filter(isControl)
        .map((s) => s.trim()),
    );
  }
  return out;
}

describe('touch targets', () => {
  it('finds a control under 44 px, and only a control', () => {
    const file = (css: string) =>
      `<button class="log more" onclick={() => go()}>+1</button><i class="dot"></i><style>${css}</style>`;
    expect(tooSmall(file('.log { min-height: 34px; }'))).toEqual(['.log']);
    expect(tooSmall(file('.wide .more { height: 40px; }'))).toEqual(['.wide .more']);
    expect(tooSmall(file('.a, button { min-height: 20px; }'))).toEqual(['button']);
    expect(tooSmall(file('.log { min-height: 44px; } .dot { height: 8px; } .log .dot { height: 8px; }'))).toEqual([]);
    expect(tooSmall(`<button\n  class={['tag', { on }]}\n></button><style>.tag { height: 30px; }</style>`)).toEqual([
      '.tag',
    ]);
    expect(
      tooSmall('<button onclick={() => go()} class="late">x</button><style>.late { height: 30px; }</style>'),
    ).toEqual(['.late']);
    expect(tooSmall('.btn.small { min-height: 36px; }')).toEqual(['.btn.small']);
  });

  it('gives every control of the app at least 44 px', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    expect(sources['app.css']).toContain('.btn.small');
    const found = Object.entries(sources).flatMap(([path, source]) =>
      tooSmall(source).map((s) => `${path.replace(/^[./]+/, '')}: ${s}`),
    );
    expect(found.sort()).toEqual([...EXCEPTIONS].sort());
  });
});
