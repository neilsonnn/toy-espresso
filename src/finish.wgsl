fn finishSurface(p:vec3f, n0:vec3f, eye:vec3f, flash:vec3f, base:vec4f, info:vec2f,
  hdr:texture_2d<f32>, hs:sampler, wear:texture_2d<f32>, ws:sampler,
  mirror:texture_2d<f32>, ms:sampler, uv:vec2f, settings:vec4f, phase:f32) -> vec3f {
  let k = i32(round(info.y));
  var n = normalize(n0);
  var albedo = base.rgb;
  var metal = base.w;
  var rough = info.x;
  let V = normalize(eye-p);
  let L = normalize(flash-p);
  let H = normalize(V+L);
  let J = dot(L,n);
  let nl = max(.0,J);
  let nv = clamp(dot(n,V),.001,1.);
  var R = reflect(-V,n);
  let xy = select(p.xz,p.xy,abs(n.z)>.8);
  let brush = select(xy,xy.yx,k==4);
  let scratches = textureSample(wear,ws,brush/139.+vec2f(.44,.16)).rg;
  let wipe = scratches.g*1.27;
  let cut = max(0.,scratches.r-.22*scratches.g-.008)*settings.y;
  var speck = 0.;
  var glow = vec3f(0.);
  if(k==1){
    let w = select(p.xz,p.yz,abs(n.x)>.7);
    let a = select(w,p.xy,abs(n.z)>.7);
    let q = vec2f(a.x*.029,a.y*.55);
    let knot = noise2(q*vec2f(.42,.051))*.65+noise2(q*vec2f(1.2,.13))*.25;
    let bands = q.y+12.*knot+.5*noise2(q*vec2f(.8,.65));
    let rings = smoothstep(.3,1.,sin(bands));
    let fibres = noise2(vec2f(q.x*3.,bands*4.));
    let pores = smoothstep(.54,.85,noise2(vec2f(q.x*5.6,bands*10.)));
    albedo *= .29+.21*knot+.35*fibres-.11*rings-.12*pores+.18*noise2(q*vec2f(.23,1.6));
    rough=.48;
  }
  if (metal>.8) {
    let strength = select(.28,1.,k==2 || k==3 || k==4);
    rough += strength*(cut*.57 + wipe*.12);
    speck = strength*cut*(.078+1.41*pow(max(.0,dot(n,H)),21.));
    R = normalize(R+vec3f(wipe*.009,0.,cut*.078)*strength);
  }
  if (k==6) {glow = albedo*.077;}
  if (k==7) { rough+=scratches.g*.17; }
  if (k==9) {
    albedo *= 1.+.24*sin(p.z*1.3+phase*13.);
    glow = vec3f(.045,.009,.0001);
  }
  if (k==10) {
    let paper = p.x < -6.;
    let center = select(vec2f(24.,-28.),vec2f(-46.8,-17.1),paper);
    let edge = select(27.14,37.98,paper)-length(p.xy-center);
    let a = phase+select(1.,-1.,paper);
    let impact = vec2f(.32*sin(a*6.)+.12*cos(a*11.),.13*cos(a*7.));
    let dx = p.xy-select(vec2f(16.48,-14.22),vec2f(-27.78,-14.37),paper)-impact;
    let d = length(dx);
    let swirl = 1.6*exp(-d*.052)+.095*sin(phase*4.-d*.32);
    let u = vec2f(cos(swirl)*dx.x+sin(swirl)*dx.y,-sin(swirl)*dx.x+cos(swirl)*dx.y);
    let f = .51*noise2(u*.34)+.29*noise2(u*1.17)+.2*noise2(u*6.);
    let micro = pow(noise2(u*4.),7.);
    let cream = mix(vec3f(.20,.044,.009),vec3f(.91,.54,.218),smoothstep(.21,.80,f));
    albedo = mix(vec3f(.096,.021,.004),cream,smoothstep(.1,3.2,d)*(.48+.52*smoothstep(.0,1.4,edge)));
    albedo = mix(albedo,vec3f(.11,.024,.006),micro);
    // Pockets of CO2 collect in a narrow ring at the ceramic wall.
    let cell = p.xy*1.36;
    let seed = hash2(floor(cell));
    let bubble = length(fract(cell)-.5)/(.07+.29*seed);
    let ring = (1.-smoothstep(1.25,2.9,edge))*step(.37,seed);
    albedo *= 1.-.67*ring*(1.-smoothstep(.68,1.18,bubble));
    glow = albedo*.12+vec3f(.38,.24,.14)*ring*(1.-smoothstep(.0,.25,abs(bubble-.72)));
  }

  if(settings.w>.5) {
    rough=.64;
    metal=0.;
    albedo=vec3f(.68,.657,.611);
    glow=vec3f(0.);
    speck=0.;
  }
  // Shopfront radiance map is log-encoded and Z-up. Widen the reflection
  // lobe with mip level. Keep the microfacet and diffuse terms separate.
  let envUV=vec2f(.75-atan2(R.x,-R.y)*.159154943,.5-asin(clamp(R.z,-1.,1.))*.318309886);
  let logRGB=textureSampleLevel(hdr,hs,envUV,clamp(rough*6.6-.32,0.,6.)).rgb;
  var env=(exp2(logRGB*17.)-1.)/1024.;
  env += vec3f(.011,.012,.019)+vec3f(.064,.061,.056)*smoothstep(.01,.58,R.z);
  let sash = smoothstep(.968,1.,abs(R.x))*(.8+.2*sin(R.z*71.));
  env += sash*vec3f(.28,.34,.46);
  // Tall windows, warm ceiling fixtures and black flags seen in polished metal.
  let above = exp(-pow(abs(R.z-.49)*13.,2.))*smoothstep(.09,.77,abs(R.x));
  let side = exp(-pow(abs(R.x-.87)*23.,2.))*smoothstep(-.48,.25,R.z);
  let lamp = exp(-pow(abs(R.z+.24)*26.,2.))*(.5+.5*cos(R.x*23.));
  let bar = exp(-pow(abs(R.x+.22)*35.,2.))*smoothstep(-.28,.66,R.z);
  env += (above*vec3f(.75,.64,.55)+side*vec3f(.52,.57,.68)+lamp*vec3f(.29,.21,.14)+bar*vec3f(.86,.76,.61))*(1.-rough);
  if(metal>.8 && abs(n.y)>.97){
    env *= .87 + .1*noise2(xy*vec2f(.039,.13));
  }
  let lod=clamp(rough*6.8,0.,3.);
  let mUV=vec2f(1.-uv.x,uv.y)+vec2f(sin(p.z*1.21)*.0004, .0013*wipe+cut*.01);
  let refl=textureSampleLevel(mirror,ms,mUV,lod);
  if(k==3 && n.y<-.94) {
    env=mix(env*.63,refl.rgb*vec3f(.93,.64,.38)+env*.19,clamp(refl.a,0.,1.));
  }
  let f0=mix(vec3f(.04),albedo,metal);
  let fresnel=f0+(1.-f0)*pow(1.-nv,5.);
  let alpha2=pow(max(.132,rough),4.);
  let nh=max(.0,dot(n,H));
  let D=alpha2/(3.14159265*pow(nh*nh*(alpha2-1.)+1.,2.));
  let g=(rough+1.)*(rough+1.)*.125;
  let G=.25/((nv*(1.-g)+g)*(nl*(1.-g)+g));
  let power=settings.x*1500000./max(1140000.,dot(flash-p,flash-p));
  let key=vec3f(1.,.92,.846)*power;
  let bounce=vec3f(.053,.046,.049)+vec3f(.11,.13,.16)*max(.0,n.z);
  let diffuse=albedo*(1.-metal)*(bounce*settings.z + key*nl);
  let roundFlash = pow(nh,145.)*.29 + pow(nh,26.)*.052;
  let direct=key*nl*f0*(D*G+roundFlash);
  let indirect=env*fresnel*settings.z*select(1.,.32,k==7);
  return max(vec3f(.0),diffuse+direct+indirect+glow+speck*key);
}

fn hash2(p:vec2f)->f32 {
  var v = fract(p.xyx*vec3f(.1031,.1030,.0973));
  v += dot(v,v.yzx+33.33);
  return fract((v.x+v.y)*v.z);
}
fn noise2(p:vec2f)->f32 {
  let a=floor(p);
  let f=fract(p);
  let t=f*f*(3.-2.*f);
  return mix(mix(hash2(a),hash2(a+vec2f(1.,0.)),t.x),mix(hash2(a+vec2f(0.,1.)),hash2(a+1.),t.x),t.y);
}
