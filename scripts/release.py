"""Set the app version everywhere in one step, so every release busts all caches.

Usage:  python scripts/release.py v9

What it changes:
- js/app.js         APP_VERSION = 'v9' (shown in Réglages and in reports)
- sw.js             VERSION = 'vh-v9' (new offline cache, old one deleted)
- index.html        styles.css?v=v9 and js/app.js?v=v9
- js/*.js           every relative import './x.js' -> './x.js?v=v9'

Why: browsers (and GitHub Pages' 10-minute cache) can otherwise serve an old module next
to a new one after a release. That happened in v8 testing (old photos.js + new app.js).
Unique URLs per version make that impossible.
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent


def sub_once(text: str, pattern: str, repl: str, path: pathlib.Path) -> str:
    new, n = re.subn(pattern, repl, text)
    if n == 0:
        sys.exit(f"pattern not found in {path.name}: {pattern}")
    return new


def main() -> None:
    if len(sys.argv) != 2 or not re.fullmatch(r"v\d+[a-z]?", sys.argv[1]):
        sys.exit("usage: python scripts/release.py v9")
    v = sys.argv[1]

    app = ROOT / "js" / "app.js"
    t = app.read_text(encoding="utf-8")
    t = sub_once(t, r"export const APP_VERSION = '[^']*';", f"export const APP_VERSION = '{v}';", app)
    app.write_text(t, encoding="utf-8", newline="\n")

    sw = ROOT / "sw.js"
    t = sw.read_text(encoding="utf-8")
    t = sub_once(t, r"const VERSION = '[^']*';", f"const VERSION = 'vh-{v}';", sw)
    sw.write_text(t, encoding="utf-8", newline="\n")

    html = ROOT / "index.html"
    t = html.read_text(encoding="utf-8")
    t = sub_once(t, r'href="styles\.css(\?v=[^"]*)?"', f'href="styles.css?v={v}"', html)
    t = sub_once(t, r'src="js/app\.js(\?v=[^"]*)?"', f'src="js/app.js?v={v}"', html)
    html.write_text(t, encoding="utf-8", newline="\n")

    for js in sorted((ROOT / "js").glob("*.js")):
        t = js.read_text(encoding="utf-8")
        new = re.sub(r"from '\./([a-z]+)\.js(\?v=[^']*)?'", rf"from './\1.js?v={v}'", t)
        if new != t:
            js.write_text(new, encoding="utf-8", newline="\n")

    print(f"released {v}")


if __name__ == "__main__":
    main()
