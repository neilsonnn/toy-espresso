"""Sample the original object-space shader networks in Cycles. No scene save."""
from pathlib import Path
import bpy, math, numpy as np
base=Path(__file__).resolve().parents[1]
dest=base/'work'/'pt'
dest.mkdir(parents=True,exist_ok=True)
old=bpy.context.scene
S=bpy.data.scenes.new('PBR maps')
bpy.context.window.scene=S
S.render.engine='CYCLES'
S.cycles.samples=2
S.cycles.max_bounces=0
S.cycles.use_denoising=False
S.render.resolution_percentage=100
S.render.image_settings.file_format='OPEN_EXR'
S.render.image_settings.color_depth='32'
S.render.use_compositing=False
C=bpy.data.objects.new('Orthographic sampler',bpy.data.cameras.new('Camera'))
S.collection.objects.link(C)
C.data.type='ORTHO'
C.data.clip_end=3000
S.camera=C
def render(file):
    S.render.filepath=str(dest/(file+'.exr'))
    bpy.ops.render.render(write_still=True)
def put(nt,node,socket,v):
    if isinstance(v,bpy.types.NodeSocket):nt.links.new(v,node.inputs[socket])
    else:node.inputs[socket].default_value=v
def emit(mat,v):
    nt=mat.node_tree
    out=next(n for n in nt.nodes if n.type=='OUTPUT_MATERIAL' and n.is_active_output)
    e=nt.nodes.new('ShaderNodeEmission')
    put(nt,e,0,v)
    put(nt,out,0,e.outputs[0])
# XZ on the three front panels, XY on the worktop. The shader sees its
# original local coordinates, right down to the rolled sheet's depth.
jobs=[
('front','Front • cold rolled 304 stainless steel',663,119,-6.5,3072),
('splash','Drip return • backsplash',610,199,-7,2560),
('kick','Plinth • front',659,63.1,-9.8,3072),
('walnut','Bar top • walnut slab',960,144,39,2048),
('oak','Support • checked oak',150,57,-256,768)]
for key,name,w,h,d,n in jobs:
    top=key=='walnut'
    wood=key in ('walnut','oak')
    mat=old.objects[name].active_material.copy()
    nt=mat.node_tree
    p=next(x for x in nt.nodes if x.type=='BSDF_PRINCIPLED')
    def value(label):
        i=p.inputs[label]
        return i.links[0].from_socket if i.is_linked else i.default_value
    mesh=bpy.data.meshes.new(key)
    mesh.from_pydata([(x*w,y*h,d) if top else (x*w,d,y*h) for x,y in [(-.5,-.5),(.5,-.5),(.5,.5),(-.5,.5)]],[],[(0,1,2,3)])
    o=bpy.data.objects.new(key,mesh)
    S.collection.objects.link(o)
    mesh.materials.append(mat)
    C.location=(0,0,500) if top else (0,-800,0)
    C.rotation_euler=(0,0,0) if top else (math.pi/2,0,0)
    C.data.ortho_scale=w
    S.render.resolution_x=n
    S.render.resolution_y=round(n*h/w)
    if wood:
        emit(mat,value('Base Color'))
    else:
        norm=nt.nodes.new('ShaderNodeSeparateXYZ')
        put(nt,norm,0,value('Normal'))
        channels=nt.nodes.new('ShaderNodeCombineXYZ')
        for i,a in enumerate([0,2]):
            m=nt.nodes.new('ShaderNodeMath')
            m.operation='ADD'
            put(nt,m,0,norm.outputs[a]);put(nt,m,1,.5)
            put(nt,channels,i,m.outputs[0])
        put(nt,channels,2,value('Roughness'))
        emit(mat,channels.outputs[0])
    render(key)
    if not wood:
        emit(mat,value('Metallic'))
        render(key+'-metal')
    S.collection.objects.unlink(o)
# Native radiance with reversible log expansion in the web material loader.
image=bpy.data.images['interior.exr']
w,h=image.size
raw=np.empty((h,w,4),'f')
image.pixels.foreach_get(raw.ravel())
np.save(dest/'interior.npy',raw[::-1,:,:3])
image=bpy.data.images['Shopfront • 4K high dynamic range']
w,h=image.size
raw=np.empty((h,w,4),'f')
image.pixels.foreach_get(raw.ravel())
rgb=raw[::-1,:,:3]
np.minimum(255,np.rint(np.log2(1+np.maximum(rgb,0)*1024)*15)).astype('B').tofile(dest/'studio.rgb')
for f in dest.glob('*.exr'):
    img=bpy.data.images.load(str(f))
    w,h=img.size
    pix=np.empty((h,w,4),'f')
    img.pixels.foreach_get(pix.ravel())
    np.save(f.with_suffix('.npy'),pix[::-1,:,:3])
