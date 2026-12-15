"""Run inside Blender with Linea Classic EE - Crema.blend loaded."""
import bpy
import json
import numpy as np
from pathlib import Path

root = Path(__file__).resolve().parents[1]
work = root / 'work'
work.mkdir(exist_ok=True)
scene = bpy.context.scene
scene.frame_set(1)
bpy.context.view_layer.update()
deps = bpy.context.evaluated_depsgraph_get()
tiles = []
parts = {}
stats = []
materials = {}
for obj in scene.objects:
    if obj.type not in {'MESH','CURVE','FONT','SURFACE'} or obj.hide_render or not obj.visible_camera:
        continue
    group = obj.users_collection[0].name.split()[0]
    if group in ('01b','09e','13','13b','13c','13d'): continue
    if group=='01c' and not obj.name.startswith(('Left return','Selector • folded foot')): continue
    if group=='07e' and not obj.name.startswith(('Lip •','Oils')): continue
    if group=='08' and not obj.name.startswith('Brewed espresso'): continue
    if obj.name.startswith(('Gauge crystal','Scale • water beading','Broken buff','Final buff')): continue
    o = obj.evaluated_get(deps)
    tile = obj.name.startswith("Subway • tile")
    if tile:
        tiles.append([round(x,6) for row in o.matrix_world.transposed() for x in row])
        if len(tiles)>1: continue
    m = o.to_mesh()
    if not m or not m.loop_triangles or not m.materials:
        o.to_mesh_clear()
        continue
    def read(source, name, width, dtype='f'):
        out = np.empty((len(source),width),dtype)
        source.foreach_get(name, out.ravel())
        return out
    # Work in the Blender world basis (mm, Z up). Use split loop normals to
    # keep custom weighted bevel normals and hard seams intact.
    M = np.eye(4,dtype='f') if tile else np.asarray(o.matrix_world,'f')
    pos = read(m.vertices,'co',3) @ M[:3,:3].T + M[:3,3]
    norm = read(m.corner_normals,'vector',3) @ np.linalg.inv(M[:3,:3])
    norm /= np.maximum(1e-12,np.linalg.norm(norm,axis=1)[:,None])
    vertex = read(m.loops,'vertex_index',1,'i').ravel()
    tris = read(m.loop_triangles,'loops',3,'i')
    keys = read(m.loop_triangles,'material_index',1,'i').ravel()
    if np.linalg.det(M[:3,:3]) < 0: tris = tris[:,::-1]
    stats.append((len(tris),group,obj.name))
    for key in np.unique(keys):
        mat = m.materials[key]
        name = mat.name
        if name.startswith(('Dial cover','Condensation')): continue
        if name.startswith('Inox • splashback'):
            print('Mirror',pos.min(axis=0),pos.max(axis=0))
        p = next((n for n in mat.node_tree.nodes if n.type=='BSDF_PRINCIPLED'),None)
        if p:
            materials[name]=[*p.inputs[0].default_value[:3],p.inputs['Metallic'].default_value,p.inputs['Roughness'].default_value]
        else:
            materials[name]=[*mat.diffuse_color[:3],mat.metallic,mat.roughness]
        ids=tris[keys==key].ravel()
        parts.setdefault(name,[]).append(np.column_stack((pos[vertex[ids]],norm[ids])))
    o.to_mesh_clear()
print(sorted(stats,reverse=True)[:14])
meta=[]
with (work/'mesh.bin').open('wb') as buf:
    for name,blocks in parts.items():
        a = np.concatenate(blocks)
        a = np.rint(a * [128,128,128,2047,2047,2047]).astype('i')
        v,ix = np.unique(a,axis=0,return_inverse=True)
        (v/[128,128,128,2047,2047,2047]).astype('f').tofile(buf)
        ix.astype('I').tofile(buf)
        meta.append([name,len(v),ix.size,materials[name],tiles if name.startswith('Fired glaze') else None])
(work/'mesh.json').write_text(json.dumps(meta,ensure_ascii=False))
print('vertices',sum(v for _,v,_,_,_ in meta),'triangles',sum(n for _,_,n,_,_ in meta)//3)
for name in ('Demitasse contents','Takeaway contents','On-camera • daylight flash'):
    print(name,bpy.data.objects[name].matrix_world.translation[:])
def camera(c):
    mat = c.matrix_world.normalized()
    P = c.calc_matrix_camera(deps,x=1080,y=1350)
    q = mat.to_quaternion()
    return [round(x,7) for x in (*mat.translation,q.x,q.y,q.z,q.w, np.degrees(2*np.arctan(1/P[1][1])))]
print([(c.name,camera(c)) for c in scene.objects if c.type=='CAMERA'][:5])
sequence=[]
for frame in range(1,241,3):
    scene.frame_set(frame)
    sequence.append(camera(scene.camera))
scene.frame_set(1)
(root/'src'/'orbit.json').write_text(json.dumps(sequence,separators=(',',':')))
# Original, procedurally generated 4K environment compressed as log radiance.
image = bpy.data.images['Shopfront • 4K high dynamic range']
w,h=image.size
raw=np.empty((h,w,4),'f')
image.pixels.foreach_get(raw.ravel())
rgb=raw[::-1,:,:3].reshape(512,4,1024,4,3).mean(axis=(1,3))
q=np.minimum(255,np.rint(np.log2(1+np.maximum(rgb,0)*1024)*15)).astype('B')
q.tofile(work/'shop.rgb')
