// Narrow adapter for three-gpu-pathtracer 0.0.30. Keep the package's BVH,
// light sampler, MIS weights and integrator. The megakernel needs Crema's
// per-object light sets, separate diffuse/glossy visibility and bounce limits.
// Both the next-event estimate and BSDF hits must see the same light.
import { readFileSync } from 'node:fs'
const { settings } = JSON.parse(readFileSync(new URL('../src/master.json', import.meta.url)))
export function cyclesLights() {
  return {
    name: 'crema-cycles-lights',
    enforce: 'pre',
    transform(source, id) {
      if (!id.includes('/three-gpu-pathtracer/src/webgpu/')) return
      const file = id.split('/').pop().split('?')[0]
      const replace = (before, after) => {
        if (!source.includes(before)) throw Error('Path tracer API changed in ' + file + ' at ' + before)
        source = source.replace(before, () => after)
      }
      switch (file) {
        case 'PathTracerBackend.js':
          // Three r187 has no r188 GPU timer. This is the package's own fallback.
          replace('THREE.GPUTimer ? new THREE.GPUTimer( renderer ) : null', 'null')
          break
        case 'PathtracerBVHComputeData.js':
          // The object buffer's first alignment word carries our receiver mask.
          replace("_alignment0: 'uint',", "receiver: 'uint',")
          replace(
            'info.object.visibleToShadowRays === false ? 0 : 1;',
            `info.object.visibleToShadowRays === false ? 0 : 1;
      recordBufferU32[ writeOffset * objectRecordStruct.getLength() + 37 ] = info.object.userData.receiver || 0;`,
          )
          break
        case 'structs.wgsl.js':
          // Words 22 and 23 in Light are unused padding. Zero denotes unrestricted.
          replace("iesProfile: 'int',", "iesProfile: 'int', receiver: 'uint', exclude: 'uint',")
          replace("}, 'LightRecord' );", "receiver: 'uint', exclude: 'uint', }, 'LightRecord' );")
          replace(
            "}, 'ScatterRecord' );",
            "baseLight: 'vec3f', isDiffuse: 'bool', }, 'ScatterRecord' );",
          )
          break
        case 'GLTFShadingModel.js':
          replace('fn bsdfEval( ctx:', 'fn bsdfEval( baseLight: ptr<function,vec3f>, ctx:')
          replace(
            'result += attenuation * diffuse;',
            `*baseLight = attenuation * diffuse;
      result += *baseLight;`,
          )
          replace(
            'result.color = ${ bsdfEvalFunc }( ctx, surf ) * abs( wi.z );',
            `var diffuseTerm=vec3f(0.);
      result.color = \${ bsdfEvalFunc }( &diffuseTerm, ctx, surf ) * abs( wi.z );
      result.baseLight = diffuseTerm * abs( wi.z );`,
          )
          replace(
            'result.color *= select( 1.0, 0.0, invalid );',
            `result.isDiffuse = lobeSample > cdfTransmission;
      result.color *= select( 1.0, 0.0, invalid );`,
          )
          break
        case 'LightsInfoNode.js':
          replace(
            'intView[ base + 21 ] = Math.round( src[ base + 21 ] );',
            `intView[ base + 21 ] = Math.round( src[ base + 21 ] );
      intView[ base + 22 ] = lights[i].userData.receiver || 0;
      intView[ base + 23 ] = lights[i].userData.exclude || 0;`,
          )
          replace(
            'lightRec = ${ this.randomLightSample }( lightIndex, position, random.zw );',
            `lightRec = \${ this.randomLightSample }( lightIndex, position, random.zw );
      lightRec.receiver = \${ bufferNode }[lightIndex].receiver;
      lightRec.exclude = \${ bufferNode }[lightIndex].exclude;`,
          )
          replace('fn getLightHits(', 'fn getLightHits(receiver: u32, baseShare: vec3f,')
          replace(
            'if ( bounce == 0u && ! ${ this.isLightVisibleToCamera }( i ) ) {',
            `let lamp = \${ bufferNode }[i];
       if (lamp.receiver != 0u && (lamp.receiver & receiver) == 0u) {continue;}
       if ( bounce == 0u && ! \${ this.isLightVisibleToCamera }( i ) ) {`,
          )
          replace(
            'lightRec.emission * throughput * misWeight',
            'lightRec.emission * throughput * misWeight * select(select(vec3f(1.),baseShare,lamp.exclude == 2u),vec3f(1.)-baseShare,lamp.exclude == 1u)',
          )
          break
        case 'PathTracerMegaKernel.js':
          replace(
            'var cameraHitLight = false;',
            `var cameraHitLight = false;
       var receiver = 0u;
       var baseShare = vec3f(0.);
       var pathDepth = vec3u(0u);`,
          )
          replace(
            '${ getLightHitsFn }( ray.origin',
            '${ getLightHitsFn }( receiver,baseShare,ray.origin',
          )
          replace(
            'lightEvalColor = evalRec.color;',
            `lightEvalColor = evalRec.color;
       if (lightRec.exclude == 1u) {lightEvalColor -= evalRec.baseLight;}
       if (lightRec.exclude == 2u) {lightEvalColor = evalRec.baseLight;}
       if (lightRec.receiver != 0u && (lightRec.receiver & objectInfo.receiver) == 0u) {lightEvalColor = vec3f(0.);}`,
          )
          replace(
            'scatterRec = ${ bsdfSampleFn }( hit, surface, view );',
            `scatterRec = \${ bsdfSampleFn }( hit, surface, view );
       receiver = objectInfo.receiver;
       baseShare = saturate(scatterRec.baseLight / max(scatterRec.color,vec3f(1e-12)));
       if (scatterRec.isTransmissive) {pathDepth.z++;}
       else if (scatterRec.isDiffuse) {pathDepth.x++;}
       else {pathDepth.y++;}
     `,
          )
          replace(
            'isTerminated = isTerminated || newBounce >= maxBounces;',
            `isTerminated = isTerminated || newBounce >= maxBounces ||
          any(pathDepth > vec3u(${settings.diffuse_bounces}u,${settings.glossy_bounces}u,${settings.transmission_bounces}u));`,
          )
          break
        default:
          return
      }
      return { code: source, map: null }
    },
  }
}
