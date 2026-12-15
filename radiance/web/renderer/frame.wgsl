struct View {
    eye: vec4f,    // focal length in pixels
    x: vec4f,      // full width
    y: vec4f,      // full height
    z: vec4f,      // display exposure
}
struct Frame {
    camera: View,
    previous: View,
    jitter: vec4f,
    scene: vec4f,  // node count, emitter count, environment scale and rotation
    sampling: vec4u, // noise seed, frame index, samples, indirect bounces
    flags: vec4f,  // pixel stride, display mode, change in lighting, bit 0 surface details / bit 1 focused light
    crop: vec4f,   // top left offset and local dimensions
    timing: vec4f, // time or previous aperture angle, reset history, environment size
    extra: vec4f,
    extra2: vec4f,
    present: vec4f, // divider fraction, left image, reference pass and samples
    stability: vec4f,
}
@group(0) @binding(0) var<uniform> frame: Frame;

const PI = 3.14159265359;
const NEAR = 0.025;
const FAR = 1e5;
const EPS = 0.00008;

// See dynamics.ts for the matching CPU mask.
const RIGID_SCENE=1u;
const CHECK_LIGHT=2u;
const SAMPLE_ALL_LIGHTS=4u;
const DENSE_LIGHT_SAMPLES=8u;
const SENSITIVE_LIGHT_CHECK=16u;
const MANY_LIGHTS=32u;
const FADE_GRID=64u;
const TRIM_PROBE=128u;
const SWEPT_BOUNDS=256u;
const HOLD_COVERAGE=512u;
const BEVEL_LIGHTING=1024u;
const PAIRED_SHADOWS=2048u;
const FOUR_PAIRS=4096u;
const THIN_SURFACES=8192u;
const LEARNED_CORRECTION=16384u;
const SHADOW_VELOCITY=32768u;
const RETAIN_IRRADIANCE=65536u;
const FILTER_REPAIRS=131072u;
const REFLECT_SHADOWS=262144u;
const STABLE_SAMPLES=524288u;
const PROJECT_SHADE=1048576u;
const SOLID_ANGLE=2097152u;
const REFLECT_DETAIL=4194304u;
const WIDE_PROBE=8388608u;

// The aperture and rigid-body renderer have disjoint parameter layouts.
fn kinetic(bit:u32)->bool {
    return frame.extra.y==0. && (u32(frame.extra.z)&bit)!=0u;
}

fn projectedGlass()->bool {
    return (u32(frame.flags.w)&2u)!=0u;
}

fn viewport(view: View) -> vec2f {
    return vec2f(view.x.w, view.y.w);
}

fn screen(view: View, point: vec3f) -> vec3f {
    let p = point - view.eye.xyz;
    let z = dot(p,view.z.xyz);
    let uv = vec2f(dot(p,view.x.xyz),-dot(p,view.y.xyz)) * view.eye.w / max(z,1e-6);
    return vec3f(uv + 0.5 * viewport(view) - frame.crop.xy,z);
}

fn cameraRay(view: View, pixel: vec2f) -> vec3f {
    let pos = (pixel + frame.crop.xy - 0.5 * viewport(view)) / view.eye.w;
    return view.z.xyz + view.x.xyz * pos.x - view.y.xyz * pos.y;
}

fn luminance(v: vec3f) -> f32 {
    return dot(v,vec3f(0.2126,0.7152,0.0722));
}

fn sq(x: f32) -> f32 { return x*x; }
fn saturate1(x: f32) -> f32 { return clamp(x,0.,1.); }

fn hash(input: u32) -> u32 {
    var x = input;
    x ^= x >> 16u;
    x *= 0x7feb352du;
    x ^= x >> 15u;
    x *= 0x846ca68bu;
    return x ^ (x >> 16u);
}

fn pixelSeed(p: vec2u) -> u32 {
    return hash(p.x ^ (p.y * 0x9e3779b9u) ^ frame.sampling.x);
}

fn sampledPixel(cell: vec2u) -> vec2u {
    if (frame.flags.x < 1.5) { return cell; }
    let globalCell = cell + vec2u(frame.crop.xy) / 2u;
    let offset=select(pixelSeed(globalCell),0u,frame.stability.y>=2.);
    let phase = (frame.sampling.y + offset) & 3u;
    return cell*2u + vec2u((phase ^ (phase >> 1u)) & 1u, phase & 1u);
}
