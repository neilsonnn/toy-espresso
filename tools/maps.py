"""Pack object-space Cycles passes and both Blender environment layers."""
import numpy as np
import cv2
from PIL import Image
from pathlib import Path
src=Path('work/pt')
dst=Path('public/pbr')
dst.mkdir(exist_ok=True)
def save(key,a,q=82):
    Image.fromarray(np.clip(np.round(a*255),0,255).astype('B')).save(dst/(key+'.webp'),quality=q,method=5)
for key in ('front','kick','splash'):
    p=np.load(src/(key+'.npy'))
    metal=np.load(src/(key+'-metal.npy'))[:,:,0]
    # Hairline ribbon meshes are exported separately at full resolution.
    nr=np.clip((p[:,:,0]-.5)*3.8,-.47,.47)
    ng=np.clip((p[:,:,1]-.5)*3.8,-.47,.47)
    save(key+'-normal',np.stack((.5+nr,.5+ng,np.sqrt(1.-nr*nr-ng*ng)),axis=-1),77)
    r=np.clip((p[:,:,2])*2.65,0,1)
    m=np.clip(metal,0,1)
    save(key+'-orm',np.stack((r,r,m),axis=-1),79)
for k in ('oak','walnut'):
    save(k,np.power(np.maximum(np.load(src/(k+'.npy')),0.),1/2.2),91)
studio=np.fromfile(src/'studio.rgb','B').reshape(2048,4096,3)
# Blender's secondary room is rotated 114 degrees, desaturated in
# HSV and added in linear light with separate RGB strengths.
room=np.load(src/'interior.npy')
room=.67*room+.33*room.max(axis=2,keepdims=True)
room=cv2.resize(room,(4096,2048))
room=np.roll(room,round(4096*114/360),axis=1)
room*=np.array([.006,.004,.009])/.67
rgb=np.exp2(studio.astype('f')/15.)+1024.*room
tex=np.clip(np.round(np.log2(rgb)*15),0,255).astype('B')
Image.fromarray(tex).save(dst/'studio.webp',lossless=True,method=3)
