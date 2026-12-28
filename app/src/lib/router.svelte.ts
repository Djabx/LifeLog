export type Route =
  | { name: 'dashboard' }
  | { name: 'tile'; id: string; event?: string }
  | { name: 'edit'; id: string }
  | { name: 'new'; template?: string }
  | { name: 'map' }
  | { name: 'settings' }
  | { name: 'overview'; period: 'month' | 'year'; key: string | null; tag: string | null }
  | { name: 'about' };

function parse(hash: string): Route {
  const path = hash.replace(/^#\/?/, '').split('?')[0];
  const [a, b, c, d] = path.split('/');
  if (a === 't' && b && c === 'edit') return { name: 'edit', id: b };
  if (a === 't' && b && c === 'e' && d) return { name: 'tile', id: b, event: d };
  if (a === 't' && b) return { name: 'tile', id: b };
  if (a === 'new') return { name: 'new', template: b };
  if (a === 'overview')
    return {
      name: 'overview',
      period: b === 'year' ? 'year' : 'month',
      key: c ?? null,
      tag: hashParams(hash).get('tag'),
    };
  if (a === 'map') return { name: 'map' };
  if (a === 'settings') return { name: 'settings' };
  if (a === 'about') return { name: 'about' };
  return { name: 'dashboard' };
}

export const router = $state({ route: parse(location.hash) as Route });
window.addEventListener('hashchange', () => {
  router.route = parse(location.hash);
  window.scrollTo(0, 0);
});

/** Parameters after « ? » in the hash (#/settings?auth_error=…). */
export function hashParams(hash = location.hash): URLSearchParams {
  const i = hash.indexOf('?');
  return new URLSearchParams(i >= 0 ? hash.slice(i + 1) : '');
}

export function go(path: string) {
  location.hash = '#/' + path.replace(/^\//, '');
}

/** Changes screen without adding a history entry (the back arrow ignores it). */
export function replace(path: string) {
  location.replace('#/' + path.replace(/^\//, ''));
}

export function back() {
  if (history.length > 1) history.back();
  else go('');
}
