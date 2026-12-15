"""Create web material calibration and display tables from master.py output."""
from pathlib import Path
import json,cv2,numpy as np
from PIL import Image
src=Path('work/master')
dst=Path('work/bakes')
dst.mkdir(exist_ok=True)
data=json.loads((src/'master.json').read_text())
settings=data['settings']
bits=json.loads(Path('work/links.json').read_text())
for light in settings['lights']:
    light['mask']=bits[light['name']] if light['linked'] else 0
surfaces={}
def rounded(a):
    if isinstance(a,list):return list(map(rounded,a))
    if isinstance(a,dict):return {k:rounded(v) for k,v in a.items()}
    if isinstance(a,(float,np.floating)):return round(float(a),6)
    return a
# 3D index order z,y,x with RGB values, as expected by Data3DTexture.
display=cv2.imread(str(src/'agx.png'),cv2.IMREAD_UNCHANGED)[::-1,:,::-1]
Image.fromarray(np.round(display/257.).astype('B')).save(dst/'agx.png',optimize=True)
arrays=[np.load(src/(k+'.npy')) for k in ('color','orm','detail')]
sz=data['tile']
def pack(name,arr):
    Image.fromarray(np.clip(arr*255+.5,0,255).astype('B')).save(dst/(name+'.webp'),quality=91,method=5)
for name,r in data['records'].items():
    i=r['index']
    y,x=divmod(i,data['side'])
    base,orm,detail=[a[y*sz+2:(y+1)*sz-2,x*sz+2:(x+1)*sz-2] for a in arrays]
    def avg(ar):return np.asarray(ar,'d').mean(axis=(0,1)).tolist()
    rough,metal,coat=avg(orm)
    props=dict(color=avg(base),roughness=rough,metalness=metal,clearcoat=coat,
               clearcoatRoughness=r['Coat Roughness'],ior=r['IOR'],transmission=r['Transmission Weight'],
               specularIntensity=min(1,2*r['Specular IOR Level']),anisotropy=r.get('Anisotropic',0),
               emission=r['emission'],emissiveIntensity=avg(detail)[2])
    if r.get('coverage'):
        props.update(coverage='finish-'+str(i)+'a',emissiveIntensity=0)
        pack(props['coverage'],detail[:,:,2])
    if name.startswith(('Hairline','Portafilter','Chrome •','Chromed','Pressed phenolic','Porcelain • feldspathic','Porcelain • warming','Triple plate','Thermoset','Single wall','Nickel • cross','Inox • worked','Chromium • rolled','Scale • ribbed','Horse •','Inox • spun','Firenze','EE rocker')):
        # Small repeats use their own calibrated 72 mm patches. Preserve
        # constant channels in linear floats instead of quantizing to bytes.
        key='finish-'+str(i)
        if 'Normal' in r['linked']:
            xy=detail[:,:,:2]-.5
            gain=min(120.,.4/max(.00001,np.quantile(abs(xy),.997)))
            packed=np.concatenate((.5+xy*gain,np.ones_like(xy[:,:,:1])),axis=-1)
            props.update(normal=key+'n',scale=.5/gain)
            pack(key+'n',packed)
        if orm.std(axis=(0,1))[0]>.001:
            props.update(orm=key+'r')
            pack(key+'r',orm[:,:,[0,0,1]])
        if 'Base Color' in r['linked'] and np.std(base,axis=(0,1)).max()>.002:
            props.update(albedo=key+'c')
            pack(key+'c',np.maximum(base,0)**(1/2.2))
    surfaces[name]=props
Path('src/master.json').write_text(json.dumps(rounded({'settings':settings,'materials':surfaces}),indent=2,ensure_ascii=False)+'\n')
