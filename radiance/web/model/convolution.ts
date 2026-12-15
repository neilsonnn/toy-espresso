import type {V2} from '../../shared/math';
import type {Layer} from './graph';

export function extent([w,h]:V2,level:number):V2{
  return [Math.ceil(w/(1<<level)),Math.ceil(h/(1<<level))];
}

function resize(name:string,size:V2,channels:number,scale:number){
  const n=channels/4;
  const [w,h]=size;
  return `
fn ${name}At(p: vec2u, part: u32) -> Tile {
    let q=(vec2f(p)+.5)/${scale}.-.5;
    let lo=vec2i(floor(q));
    let hi=lo+1;
    let w=fract(q);
    let a=vec2u(max(lo,vec2i(0)));
    let b=min(vec2u(hi),vec2u(${w-1}u,${h-1}u));
    let top=a.y*${w}u;
    let bottom=b.y*${w}u;
    let x0=a.x*${n}u+part;
    let x1=b.x*${n}u+part;
    let t=mix(${name}[top*${n}u+x0],${name}[top*${n}u+x1],Scalar(w.x));
    let s=mix(${name}[bottom*${n}u+x0],${name}[bottom*${n}u+x1],Scalar(w.x));
    return mix(t,s,Scalar(w.y));
}`;
}

// Four consecutive outputs share each input scalar. Input and output channels
// are multiples of four, so the packed weight order requires no tail masks.
export function convolution(l:Layer,size:V2,half:boolean,coarse:boolean) {
  const [w,h]=extent(size,l.level);
  const stride=l.kernel===2?2:1;
  const [sw,sh]=extent(size,l.level-(stride===2?1:0));
  const parts=l.output/4;
  const chunks=Array.from({length:parts},(_,i)=>i);
  const inputs=l.input/4;
  const types=half?'enable f16;\nalias Scalar=f16;':'alias Scalar=f32;';
  const inputType=l.source==='features'?'vec4f':'Tile';
  const outputType=l.last?'vec4f':'Tile';
  const detail=(l.merge??0)/4;
  const resizeHelpers=l.merge?`
@group(0) @binding(3) var<storage,read> detail: array<Tile>;
${resize('inputData',extent(size,1),16,2)}
${coarse?'@group(0) @binding(4) var<storage,read> low: array<Tile>;'+resize('low',extent(size,2),16,4):''}`:'';
  const read=l.merge?`
          var x:Tile;
          if(t<${detail}u){x=detail[index*${detail}u+t];}
          else {x=inputDataAt(p,t-${detail}u)${coarse?`+lowAt(p,t-${detail}u)`:''};}`:
    `let x=Tile(inputData[offset+t]);`;
  const offset=l.kernel===1?'let offset=index*'+inputs+'u;':`
        let q=vec2u(vec2i(p)*${stride}+vec2i(i32(k%${l.kernel}u),i32(k/${l.kernel}u))-${l.kernel===3?1:0});
        if(any(q>=vec2u(${sw},${sh}))){continue;}
        let offset=(q.y*${sw}u+q.x)*${inputs}u;`;
  const multiply=chunks.map(j=>{
    const products=['x','y','z','w'].map((a,i)=>'x.'+a+'*weights[base+'+(i*parts+j)+'u]');
    return 'v'+j+' += '+products.join(' + ')+';';
  }).join('\n            ');
  const normalize=l.normalize||['middle1','middle3','coarse1','coarse3'].includes(l.name);
  const sumSquares=chunks.map(j=>'dot(vec4f(v'+j+'),vec4f(v'+j+'))').join('+');
  const scale=normalize?`let inv=Scalar(inverseSqrt(.0001+(${sumSquares})/${l.output}.));
    ${chunks.map(j=>'v'+j+' *= inv;').join('\n    ')}`:'';
  const store=chunks.map(j=>{
    const value=l.linear||l.last?'v'+j:`max(v${j},v${j}*Scalar(.125))`;
    return `outputData[index*${parts}u+${j}u]=${outputType}(${value});`;
  }).join('\n    ');
  return `${types}
alias Tile=vec4<Scalar>;
@group(0) @binding(0) var<storage,read> inputData: array<${inputType}>;
@group(0) @binding(1) var<storage,read> weights: array<Tile>;
@group(0) @binding(2) var<storage,read_write> outputData: array<${outputType}>;
${resizeHelpers}

@compute @workgroup_size(8,8)
fn convolution(@builtin(global_invocation_id) gid:vec3u){
    let p=gid.xy;
    if(any(p>=vec2u(${w},${h}))){return;}
    let index=p.y*${w}u+p.x;
    ${chunks.map(j=>'var v'+j+'=weights['+j+'];').join('\n    ')}
    for(var k=0u;k<${l.kernel*l.kernel}u;k++){
        ${offset}
        for(var t=0u;t<${inputs}u;t++){
            ${read}
            let base=${parts}u+(k*${inputs}u+t)*${l.output}u;
            ${multiply}
        }
    }
    ${scale}
    ${store}
}`;
}
