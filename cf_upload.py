"""Uploads a jar to a CurseForge project through the official upload API.
    python cf_upload.py <token file> <project id> <jar> <changelog.md> [--mc=1.20.1] [--loader=Forge] [--java=17]
                        [--lookup] [--relations=slug:requiredDependency,...] [--name=Display name]
"""
import json
import sys
import urllib.request
import uuid


def arg(name, default):
    return next((a.split('=', 1)[1] for a in sys.argv if a.startswith('--' + name + '=')), default)


token = open(sys.argv[1]).read().strip()
project, jar, changelog = sys.argv[2], sys.argv[3], sys.argv[4]
API = 'https://minecraft.curseforge.com/api'
mc, loader, java = arg('mc', '1.20.1'), arg('loader', 'Forge'), arg('java', '17')


def get(path):
    req = urllib.request.Request(API + path, headers={'X-Api-Token': token, 'User-Agent': 'mod-uploader'})
    return json.load(urllib.request.urlopen(req))


types = {t['id']: t['slug'] for t in get('/game/version-types')}
versions = get('/game/versions')
major = 'minecraft-' + '-'.join(mc.split('.')[:2])
want = {(major, mc), ('modloader', loader), ('environment', 'Client'), ('environment', 'Server'), ('java', 'Java ' + java)}
ids = [v['id'] for v in versions if (types.get(v['gameVersionTypeID']), v['name']) in want]
print('game versions', len(ids), 'of', len(want))
if '--lookup' in sys.argv or len(ids) != len(want):
    sys.exit(0)

name = arg('name', jar.replace('\\', '/').split('/')[-1])
meta = {'changelog': open(changelog, encoding='utf-8').read(), 'changelogType': 'markdown',
        'displayName': name, 'gameVersions': ids, 'releaseType': 'release'}
rel = arg('relations', '')
if rel:
    meta['relations'] = {'projects': [{'slug': r.split(':')[0], 'type': r.split(':')[1]} for r in rel.split(',')]}
b = uuid.uuid4().hex
fname = jar.replace('\\', '/').split('/')[-1]
body = (f'--{b}\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n{json.dumps(meta)}\r\n'
        f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="{fname}"\r\n'
        f'Content-Type: application/java-archive\r\n\r\n').encode() + open(jar, 'rb').read() + f'\r\n--{b}--\r\n'.encode()
req = urllib.request.Request(f'{API}/projects/{project}/upload-file', data=body, method='POST',
                             headers={'X-Api-Token': token, 'User-Agent': 'mod-uploader',
                                      'Content-Type': f'multipart/form-data; boundary={b}'})
print(urllib.request.urlopen(req).read().decode())
