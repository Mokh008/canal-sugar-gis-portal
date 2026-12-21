"""Builds assets/vendor/daisyui-mk.css — daisyUI 5 components, prefixed.

Why a script and not Tailwind: this machine can't run the Tailwind CLI
(and there is no Node), so instead of compiling daisyUI as a Tailwind
plugin we take daisyUI's own prebuilt per-component CSS files and:

  1. prefix every class with "d-" (".btn" -> ".d-btn", ".sm\\:btn" ->
     ".sm\\:d-btn") so they never collide with the portal's own classes
     (style.css already has a .btn, .card, ... for the landing page);
  2. unwrap their @layer blocks — the portal's CSS is unlayered, and an
     unlayered `button {}` / `table {}` rule would otherwise beat every
     daisyUI rule regardless of specificity;
  3. drop daisyUI's colour themes: the portal's own light/dark colours
     are set as daisyUI variables in assets/css/ui-theme.css.

Run from the project root:   python tools/build-daisyui.py
(or, where running .py files is blocked:  python - < tools/build-daisyui.py)
"""
import re
import urllib.request

VERSION = '5.0.43'
BASE = f'https://cdn.jsdelivr.net/npm/daisyui@{VERSION}/'
FILES = ['base/properties.css'] + [f'components/{c}.css' for c in (
    'alert', 'badge', 'button', 'card', 'checkbox', 'collapse', 'divider', 'fieldset', 'input',
    'label', 'link', 'loading', 'modal', 'progress', 'select', 'skeleton', 'stat',
    'status', 'tab', 'table', 'toggle', 'tooltip')]
OUT = 'assets/vendor/daisyui-mk.css'
PREFIX = 'd-'


def fetch(path):
    with urllib.request.urlopen(BASE + path, timeout=60) as r:
        return r.read().decode('utf-8')


def unwrap_layers(css):
    """Removes `@layer name {` ... `}` wrappers, keeping their contents."""
    out, i = [], 0
    while True:
        m = re.compile(r'@layer\s+[\w.-]+\s*\{').search(css, i)
        if not m:
            out.append(css[i:])
            return ''.join(out)
        out.append(css[i:m.start()])
        depth, j = 1, m.end()
        while depth:
            depth += {'{': 1, '}': -1}.get(css[j], 0)
            j += 1
        out.append(unwrap_layers(css[m.end():j - 1]))
        i = j


CLASS = re.compile(r'\.((?:[a-z0-9]+\\:)*)(-?[a-zA-Z_][\w-]*)')


def prefix_selectors(css):
    """Prefixes class names in selectors only (text before each `{`).
    Declarations (after `{`, up to `}` or `;`) are left untouched, so
    values such as `.5rem` are safe."""
    out, i, n = [], 0, len(css)
    while i < n:
        j = css.find('{', i)
        if j < 0:
            out.append(css[i:])
            break
        # The selector/prelude is the text after the last `;` or `}` before `{`.
        k = max(css.rfind(';', i, j), css.rfind('}', i, j))
        head = css[i:k + 1] if k >= i else ''
        sel = css[k + 1:j] if k >= i else css[i:j]
        if not sel.lstrip().startswith('@'):
            sel = CLASS.sub(lambda m: '.' + m.group(1) + PREFIX + m.group(2), sel)
        out.append(head + sel + '{')
        i = j + 1
    return ''.join(out)


def main():
    parts = [f'/*! daisyUI {VERSION} (MIT) — prefixed "{PREFIX}", layers removed, no themes. Built by tools/build-daisyui.py */']
    for f in FILES:
        css = fetch(f)
        css = re.sub(r'/\*.*?\*/', '', css, flags=re.S)
        parts.append(prefix_selectors(unwrap_layers(css)))
    with open(OUT, 'w', encoding='utf-8', newline='\n') as fh:
        fh.write('\n'.join(parts) + '\n')
    print('wrote', OUT)


main()
