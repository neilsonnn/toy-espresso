"""Read Crema's saved view, lights and material networks without modifying the source file."""
import bpy, json, math, numpy as np
from pathlib import Path
from mathutils import Vector
root=Path(__file__).resolve().parents[1]
dest=root/'work'/'master'
dest.mkdir(parents=True,exist_ok=True)
s=bpy.context.scene
s.frame_set(1)
cycles=s.cycles
settings={k:getattr(cycles,k) for k in ('max_bounces','diffuse_bounces','glossy_bounces','transmission_bounces','transparent_max_bounces','samples','sample_clamp_direct','sample_clamp_indirect','blur_glossy','filter_width','denoiser','pixel_filter_type')}
settings.update(camera=s.camera.name,lens=s.camera.data.lens,sensor=s.camera.data.sensor_width,exposure=s.view_settings.exposure,view=s.view_settings.view_transform,look=s.view_settings.look)
# Export Blender's own view transform, contrast look and custom RGB curves
# as a log-spaced 3D LUT. Exposure remains an independent scene-linear stop.
n=48
L=np.exp2(np.linspace(0,19,n,dtype=np.float32))-1.
z,y,x=np.meshgrid(L,L,L,indexing='ij')
rgb=np.stack((x,y,z),axis=-1)/1024.
image=bpy.data.images.new('Crema colour response',n*n,n,float_buffer=True,alpha=True)
image.pixels.foreach_set(np.concatenate((rgb,np.ones((*rgb.shape[:3],1),'f')),axis=-1).ravel())
image.update()
s.view_settings.exposure=0
s.render.image_settings.file_format='PNG'
s.render.image_settings.color_mode='RGB'
s.render.image_settings.color_depth='16'
s.render.dither_intensity=0
image.save_render(str(dest/'agx.png'),scene=s)
s.view_settings.exposure=settings['exposure']
lights=[]
for o in s.objects:
 if o.type!='LIGHT' or o.hide_render or o.data.energy<=0:continue
 l=o.data
 if l.type!='AREA':continue
 mat=o.matrix_world
 tracked=bool(o.parent and o.parent.name.startswith('Handheld'))
 if tracked:mat=s.camera.matrix_world.inverted()@mat
 q=mat.to_quaternion()
 receivers=o.light_linking.receiver_collection
 lights.append(dict(name=o.name,position=list(mat.translation),rotation=[q.x,q.y,q.z,q.w],tracked=tracked,
              size=[l.size,l.size_y if l.shape in ('RECTANGLE','ELLIPSE') else l.size],shape=l.shape,spread=l.spread,
              rgb=list(l.color),watts=l.energy*2**l.exposure,diffuse=o.visible_diffuse,glossy=o.visible_glossy,
              linked=bool(receivers)))
settings['lights']=lights
# The same objects appear in many locations. Evaluate linked inputs in
# millimetre-sized object-space swatches, in one Cycles render per channel group.
meta=list(dict.fromkeys(m[0] for m in json.loads((root/'work'/'mesh.json').read_text())))
world=bpy.data.scenes.new('Material calibration')
bpy.context.window.scene=world
world.render.engine='CYCLES'
world.cycles.samples=2
world.cycles.max_bounces=0
world.cycles.use_denoising=False
world.render.use_compositing=False
world.render.image_settings.file_format='OPEN_EXR'
world.render.image_settings.color_depth='32'
world.render.resolution_percentage=100
world.render.film_transparent=True
C=bpy.data.objects.new('Material camera',bpy.data.cameras.new('Calibration'))
world.collection.objects.link(C)
world.camera=C
C.location=(0,-800,0)
C.rotation_euler.x=math.pi/2
C.data.type='ORTHO'
C.data.clip_end=2400
side=math.ceil(math.sqrt(len(meta)))
tile=192
step=72
C.data.ortho_scale=side*step
world.render.resolution_x=world.render.resolution_y=side*tile
records={}
channels=[]
def link(t,node,i,v):
 if isinstance(v,bpy.types.NodeSocket):t.links.new(v,node.inputs[i])
 else:node.inputs[i].default_value=v
for i,name in enumerate(meta):
 mat=bpy.data.materials[name].copy()
 t=mat.node_tree
 p=next((n for n in t.nodes if n.type=='BSDF_PRINCIPLED'),None)
 if not p:continue
 def value(key):
  a=p.inputs[key]
  if a.is_linked:return a.links[0].from_socket
  return a.default_value
 props={k:p.inputs[k].default_value for k in ('IOR','Specular IOR Level','Coat IOR','Coat Roughness','Anisotropic','Transmission Weight','Subsurface Weight','Emission Strength') if k in p.inputs}
 props.update(index=i,emission=list(p.inputs['Emission Color'].default_value)[:3],linked=[a.name for a in p.inputs if a.is_linked])
 records[name]=props
 mesh=bpy.data.meshes.new('Probe')
 half=.504*step
 mesh.from_pydata([(-half,0,-half),(half,0,-half),(half,0,half),(-half,0,half)],[],[(0,1,2,3)])
 obj=bpy.data.objects.new(name,mesh)
 world.collection.objects.link(obj)
 obj.location=(((i%side)-(side-1)*.5)*step,0,((side-1)*.5-i//side)*step)
 mesh.materials.append(mat)
 orm=t.nodes.new('ShaderNodeCombineXYZ')
 for j,k in enumerate(('Roughness','Metallic','Coat Weight')):link(t,orm,j,value(k))
 norm=t.nodes.new('ShaderNodeSeparateXYZ')
 if p.inputs['Normal'].is_linked:link(t,norm,0,value('Normal'))
 ns=t.nodes.new('ShaderNodeCombineXYZ')
 for j,k in enumerate((0,2)):
  add=t.nodes.new('ShaderNodeMath');add.operation='ADD'
  link(t,add,0,norm.outputs[k]);link(t,add,1,.5)
  link(t,ns,j,add.outputs[0])
 mix=next((n for n in t.nodes if n.type=='MIX_SHADER'),None)
 if mix and name.startswith('Hairline'):
  # The polished substrate is already beneath the grooves. The Mix Shader
  # factor gives the projected bank coverage in each footprint.
  props['coverage']=True
  link(t,ns,2,mix.inputs[0].links[0].from_socket)
 else:link(t,ns,2,value('Emission Strength'))
 out=next(n for n in t.nodes if n.type=='OUTPUT_MATERIAL' and n.is_active_output)
 e=t.nodes.new('ShaderNodeEmission')
 link(t,out,0,e.outputs[0])
 channels.append((t,e,[value('Base Color'),orm.outputs[0],ns.outputs[0]]))
(dest/'master.json').write_text(json.dumps(dict(settings=settings,records=records,side=side,tile=tile),ensure_ascii=False))
for idx,key in enumerate(('color','orm','detail')):
 for t,e,v in channels:
  for wire in list(e.inputs[0].links):t.links.remove(wire)
  link(t,e,0,v[idx])
 file=dest/(key+'.exr')
 world.render.filepath=str(file)
 bpy.ops.render.render(write_still=True)
 img=bpy.data.images.load(str(file))
 w,h=img.size
 pix=np.empty((h,w,4),'f')
 img.pixels.foreach_get(pix.ravel())
 np.save(file.with_suffix('.npy'),pix[::-1,:,:3])
