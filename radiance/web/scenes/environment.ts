// Radiance RGBE scanlines, in the -Y +X orientation of our latitude-longitude maps.
export function decodeHDR(source: Uint8Array) {
  const header = new TextDecoder().decode(source.subarray(0,512));
  const size = /-Y (\d+) \+X (\d+)\n/.exec(header);
  if (!size) throw new Error('Expected an RGBE latitude-longitude map');
  const width = Number(size[2]), height = Number(size[1]);
  let pos = size.index + size[0].length;
  const row = new Uint8Array(width*4);
  const pixels = new Float32Array(width*height*3);
  for (let y=0;y<height;y++) {
    if (source[pos]!==2 || source[pos+1]!==2 || source[pos+2]*256+source[pos+3]!==width)
      throw new Error('Bad HDR scanline '+y);
    pos+=4;
    for (let i=0;i<row.length;) {
      const code = source[pos++];
      if (!code) throw new Error('Truncated RGBE scanline');
      const count = code>128 ? code-128 : code;
      if (code>128) row.fill(source[pos++],i,i+count);
      else { row.set(source.subarray(pos,pos+count),i); pos+=count; }
      i+=count;
    }
    for (let x=0;x<width;x++) {
      const e=row[3*width+x];
      const scale = e===0?0:2**(e-136);
      for (let c=0;c<3;c++) pixels[(y*width+x)*3+c] = row[x+c*width]*scale;
    }
  }
  return {width,height,pixels};
}

export function buildSky(map:ReturnType<typeof decodeHDR>) {
  const {width,height,pixels} = map;
  const n=width*height, data=new Float32Array(n*8);
  const mass=new Float64Array(n);
  let total=0;
  for(let y=0;y<height;y++) {
    const area=2*Math.PI/width*(Math.cos(Math.PI*y/height)-Math.cos(Math.PI*(y+1)/height));
    for(let x=0;x<width;x++) {
      const i=y*width+x;
      const r=pixels[i*3], g=pixels[i*3+1], b=pixels[i*3+2];
      const luminance=.2126*r+.7152*g+.0722*b;
      data[i*8]=r;
      data[i*8+1]=g;
      data[i*8+2]=b;
      data[i*8+3]=luminance;
      mass[i]=area*luminance;
      total+=mass[i];
    }
  }
  if(total<=0) throw new Error('Empty HDR environment');
  // Walker alias table over solid angle. Store the per-steradian density for MIS.
  const small:number[]=[], large:number[]=[];
  for(let i=0;i<n;i++){
    data[i*8+3]/=total;
    mass[i]*=n/total;
    (mass[i]<1?small:large).push(i);
  }
  while(small.length && large.length) {
    const a=small.pop()!,b=large.pop()!;
    data[8*a+4]=mass[a];
    data[8*a+5]=b;
    mass[b]-=1-mass[a];
    (mass[b]<1?small:large).push(b);
  }
  for (const i of [...small,...large]) data[8*i+4]=1;
  return {width,height,data,average:total/(4*Math.PI)};
}

// A broad warm sun adds a directional penumbra to the overcast panorama.
// Add this before building the table so the integral and importance weights agree.
export function sunlit(map:ReturnType<typeof decodeHDR>) {
  const {width,height,pixels}=map;
  let mean=0;
  for(let y=0;y<height;y++){
    const area=(Math.cos(Math.PI*y/height)-Math.cos(Math.PI*(y+1)/height))/(2*width);
    for(let x=0;x<width;x++){
      const i=3*(x+width*y);
      mean+=area*(pixels[i]*.2126+pixels[i+1]*.7152+pixels[i+2]*.0722);
    }
  }
  const sun=[-.68,.56,-.47];
  const norm=Math.hypot(...sun);
  for(let y=0;y<height/2;y++){
    const theta=(y+.5)*Math.PI/height;
    for(let x=0;x<width;x++){
      const phi=2*Math.PI*((x+.5)/width-.5);
      const cosTheta=((sun[0]*Math.cos(phi)+sun[2]*Math.sin(phi))*Math.sin(theta)+
        sun[1]*Math.cos(theta))/norm;
      if(cosTheta<.92) continue;
      const glow=mean*(265*Math.exp(320*(cosTheta-1))+4*Math.exp(60*(cosTheta-1)));
      const i=3*(x+width*y);
      pixels[i]+=glow;
      pixels[i+1]+=glow*.836;
      pixels[i+2]+=glow*.576;
    }
  }
  return map;
}
