# Puts the four scripts into the page. Plain text in, plain text out: nothing is minified.
# Run: python3 source/build.py   It rewrites index.html, manifest.webmanifest and sw.js in the folder above.
import json, pathlib, re
src = pathlib.Path(__file__).parent
here = src.parent
page = (src / 'page.html').read_text(encoding='utf8')
for mark, name in [('/*CORE-MUSIC*/', 'core-music.js'), ('/*CORE-EAR*/', 'core-ear.js'), ('/*CORE-ENGINE*/', 'core-engine.js'), ('/*APP*/', 'app.js')]:
    code = (src / name).read_text(encoding='utf8').rstrip()
    assert '</script' not in code and mark in page
    page = page.replace(mark, code)
app = here
head = """<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" href="icon-192.png">
<link rel="apple-touch-icon" href="icon-192.png">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#1b2129" media="(prefers-color-scheme: dark)">
<meta name="mobile-web-app-capable" content="yes">"""
worker = """<script>
/* Lets the phone keep a copy, so the app opens with no signal. */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});
</script>
</body>"""
standalone = re.sub(r'<meta name="claude:search"[^>]*>\n', '', page)
assert standalone != page and '<link rel="preconnect"' in standalone and standalone.count('</body>') == 1
standalone = standalone.replace('<link rel="preconnect"', head + '\n<link rel="preconnect"', 1).replace('</body>', worker)
(app / 'index.html').write_text(standalone, encoding='utf8')
(app / 'manifest.webmanifest').write_text(json.dumps({
    "name": "Piano play-along", "short_name": "Play-along",
    "description": "Load your notes and play along: the keys to press light up and the roll waits for you.",
    "start_url": "./", "scope": "./", "display": "standalone", "orientation": "any",
    "background_color": "#12161c", "theme_color": "#12161c",
    "icons": [
        {"src": "icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any"},
        {"src": "icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any"},
        {"src": "icon-maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable"}
    ]}, indent=2) + '\n', encoding='utf8')
(app / 'sw.js').write_text("""/* Keeps a copy of the app on the device. Online, it always fetches the newest files; offline, it uses the copy. */
const CACHE = 'play-along-v1';
const FILES = ['./', 'index.html', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});
""", encoding='utf8')
print('index.html', len(standalone), 'bytes')
