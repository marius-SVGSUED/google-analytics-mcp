/**
 * Host theming.
 *
 * Hosts do NOT inject their design tokens into the View automatically — the spec
 * hands them over in `hostContext.styles.variables` and expects the View to apply
 * them and to carry its own fallbacks for every variable it uses. So this module
 * writes the host's values onto :root, and styles.css declares a full fallback
 * palette underneath.
 */

import type { HostContext } from './bridge';

/** Keys the host may send. Anything outside this set is ignored. */
const ALLOWED_PREFIXES = ['--color-', '--font-', '--border-', '--shadow-', '--text-', '--heading-'];

function isAllowedKey(key: string): boolean {
  return ALLOWED_PREFIXES.some((p) => key.startsWith(p));
}

/**
 * A CSS custom property value is inserted verbatim into a stylesheet, so it is
 * worth being narrow about what we accept. Reject anything that could terminate
 * the declaration or pull in a remote resource.
 */
function isSafeValue(value: string): boolean {
  if (value.length > 256) return false;
  if (/[;{}<>]/.test(value)) return false;
  if (/url\s*\(/i.test(value)) return false;
  if (/@import/i.test(value)) return false;
  return true;
}

const applied = new Set<string>();

export function applyHostContext(ctx: HostContext | undefined): void {
  if (!ctx) return;
  const root = document.documentElement;

  if (ctx.theme === 'light' || ctx.theme === 'dark') {
    root.setAttribute('data-theme', ctx.theme);
  }

  const vars = ctx.styles?.variables;
  if (vars) {
    // Clear variables the host previously set but has now dropped, otherwise a
    // theme switch leaves stale colours behind.
    for (const key of applied) {
      if (!(key in vars) || vars[key] === undefined) {
        root.style.removeProperty(key);
        applied.delete(key);
      }
    }
    for (const [key, value] of Object.entries(vars)) {
      if (value === undefined || !isAllowedKey(key) || !isSafeValue(value)) continue;
      root.style.setProperty(key, value);
      applied.add(key);
    }
  }

  const fonts = ctx.styles?.css?.fonts;
  if (fonts && isSafeValue(fonts)) {
    root.style.setProperty('--font-sans', fonts);
  }
}
