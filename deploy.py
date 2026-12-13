#!/usr/bin/env python3
"""Deploy do site de imóveis na Cloudflare: embute o dist/ no Worker + API."""
import base64, json, os, subprocess, sys

ROOT = os.path.dirname(os.path.abspath(__file__))
DIST = os.path.join(ROOT, 'dist')

files = {}
for dirpath, _, names in os.walk(DIST):
    for n in names:
        full = os.path.join(dirpath, n)
        rel = '/' + os.path.relpath(full, DIST).replace(os.sep, '/')
        files[rel] = base64.b64encode(open(full, 'rb').read()).decode()

api = open(os.path.join(ROOT, 'worker', 'worker.js')).read()

worker = f"""
const FILES = {json.dumps(files)};
const TYPES = {{'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.xml':'application/xml','.txt':'text/plain','.webmanifest':'application/manifest+json','.ico':'image/x-icon','.json':'application/json'}};
{api}
export default {{
  async fetch(req, env) {{
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) return handleApi(env, req, url);
    let path = url.pathname;
    if (path === '/') path = '/index.html';
    else if (path.endsWith('/')) path += 'index.html';
    let b64 = FILES[path];
    if (!b64) {{ path = '/index.html'; b64 = FILES[path]; }}
    const ext = path.slice(path.lastIndexOf('.'));
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    return new Response(bytes, {{ headers: {{
      'content-type': (TYPES[ext] || 'application/octet-stream') + '; charset=utf-8',
      'cache-control': path.endsWith('.html') ? 'no-cache' : 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
    }} }});
  }}
}};
"""

code = """
async () => {
  const meta = {
    main_module: 'worker.js',
    compatibility_date: '2026-12-12',
    bindings: [{ type: 'kv_namespace', name: 'IMOVEIS_KV', namespace_id: 'b3397e5557a0491aa1e35975fe07b6c0' }],
  };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
  form.append('worker.js', new Blob([%s], { type: 'application/javascript+module' }), 'worker.js');
  const r = await cloudflare.request({ method: 'PUT', path: `/accounts/${accountId}/workers/scripts/site1`, body: form });
  return { success: r.success };
}
""" % json.dumps(worker)

r = subprocess.run(['/opt/hatch/bin/cloudflare', 'execute', '--arguments-json', json.dumps({'code': code})],
                   capture_output=True, text=True, timeout=300)
print(r.stdout[-500:], r.stderr[-300:])
sys.exit(r.returncode)
