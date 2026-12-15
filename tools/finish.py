"""Offline maps. The emissive environment comes directly from the Blender scene."""
import numpy as np
from PIL import Image, ImageDraw
from pathlib import Path
import random
shop=np.fromfile('work/shop.rgb','B').reshape(512,1024,3)
Image.fromarray(shop).save('public/shop.webp', lossless=True, method=6)
random.seed(361)
r=random.uniform
# Sparse arcs made by a polishing cloth. A separate channel carries the
# softer wipe trails, so neither drives the metal's base colour.
n=1024
hair=Image.new('L',(n*2,n*2))
film=Image.new('L',hair.size)
for layer,count in [(hair,780),(film,3000)]:
    pen=ImageDraw.Draw(layer)
    for k in range(count):
        cx,cy=r(-1,1)*n+1800,r(0,2*n)
        if layer==hair:
            x,y=r(0,n*2),r(0,n*2)
            length=r(2,230)*r(.05,1)
            tilt=r(-.32,.14) if k%5 else r(-1.7,1.7)
            strength=int(r(30,245))
        else:
            x,y=r(-180,2010),r(-240,2000)
            length=r(28,480)
            tilt=.1+.33*np.sin(x*.01+y*.003)
            strength=int(r(10,104))
        radius=r(900,4200)
        for j in range(12):
            def path(t):
                d=t*length
                return x+d*(tilt+d/radius),y+d
            pen.line([path(j/12),path((j+1)/12)],int(strength*np.sin((j+.5)*np.pi/12)),1 if layer==hair else int(r(1,5)))
from PIL import ImageFilter
film=film.filter(ImageFilter.GaussianBlur(4))
Image.merge('RGB',(hair,film,film)).resize((n,n),Image.Resampling.LANCZOS).save('public/steel.webp',quality=88,method=5)
