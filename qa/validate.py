"""Build the branch payload and check its release format with no car or SDK."""
from pathlib import Path
import sys, json, tarfile, subprocess, hashlib
from xml.etree.ElementTree import fromstring
root=Path(__file__).resolve().parent.parent
manifest=json.loads((root/'mgu-repo.json').read_text())
assert manifest['schema']==1
apps=manifest['apps']
assert apps['mguHmi']==['ID7']
app=next((root/'apps').glob('*/app.json'))
data=json.loads(app.read_text())
build=apps['build']
fmt={'id':data['id'],'version':data['version']}
assert app.parent.name==fmt['id']
assert (root/apps['path'].replace('*',fmt['id'])/apps['manifest'])==app
assert not build.get('network')
for part in build['shared']: assert (root/part).exists()
subprocess.run([sys.executable,'-B',build['python']]+[x.format(**fmt) for x in build['args']],cwd=root,check=True)
out=root/build['output'].format(**fmt)
assert out.name=='{id}@{version}.tgz'.format(**fmt)
def read(name):return ar.extractfile('package/'+name).read()
with tarfile.open(out) as ar:
 for item in ar:
  assert item.name.split('/')[0]=='package' and '..' not in item.name.split('/')
  assert item.isdir() or item.isfile()
  assert not any(n in item.name for n in ['oap-sdk','node_modules','.env','sync.json','pending.json','__pycache__','.key','.pem'])
 pkg=json.loads(read('package.json'))
 assert pkg['name']==fmt['id'] and pkg['version']==fmt['version']
 assert pkg['mguHmi']==['ID7'] and pkg['mguInternet']
 assert read(pkg['main'])==(app.parent/'main.js').read_bytes()
 assert read('javascript/snapshot.js')==(app.parent/'snapshot.js').read_bytes()
 assert read("javascript/link.js")==(app.parent/"link.js").read_bytes()
 assert b"require('oap-sdk')" in read('javascript/kit/mgu.js')
 assert read('javascript/LICENSE')
 assert read('rhmiData/variantGroups/Common/images/aument_drive_icon.png').startswith(b'\x89PNG')
 desc=json.loads(read('rhmiData/application.json'))['application']['uiDescriptions']
 assert len(desc)==1 and desc[0]['hmi']==['ID7']
 fromstring(read('rhmiData/uiDescriptions/ID7/application.xml'))
 proxy=json.loads(read('manifest.json'))['proxies']
 for iface,sub in data['signals'].items():
  for field in sub:
   if not field.startswith('_'): assert proxy[iface]['attributes'][field]=='rs'
print('Validated',hashlib.sha256(out.read_bytes()).hexdigest())
