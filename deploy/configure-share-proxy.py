#!/usr/bin/env python3
"""Install only the share location in the existing files HTTPS virtual host."""
from pathlib import Path
import re
import subprocess

config = Path.home() / '.config/nginx/nginx.conf'
snippet = (Path(__file__).parent / 'nginx/file-share-location.conf').read_text()
original = config.read_text()
# Require the known host and upstream, leaving all other vhosts untouched.
pattern = r'(server_name files\.timbhanson\.com;)(.*?)(\n    location / \{\n        proxy_pass http://127\.0\.0\.1:3000;)'
match = re.search(pattern, original, re.S)
if not match:
    raise SystemExit('Expected files HTTPS proxy was not found')
if snippet.strip() in match.group(2):
    raise SystemExit(0)
if 'location = /api/file-shares/download' in match.group(2):
    raise SystemExit('Conflicting share proxy configuration; refusing to overwrite')
updated = original[:match.start(3)] + '\n' + snippet + original[match.start(3):]
try:
    config.write_text(updated)
    subprocess.run(['podman', 'exec', 'nginx', 'nginx', '-t'], check=True)
    subprocess.run(['podman', 'exec', 'nginx', 'nginx', '-s', 'reload'], check=True)
except BaseException:
    config.write_text(original)
    subprocess.run(['podman', 'exec', 'nginx', 'nginx', '-s', 'reload'], check=False)
    raise
print('Verified files HTTPS share route; capability logging disabled')
