fn visibility(p:vec3f, n:vec3f, light:vec3f, projection:mat4x4f, depths:texture_depth_2d, pixel:vec2f, state:vec2f) -> f32 {
  let dim = vec2f(textureDimensions(depths));
  let incidence = clamp(dot(normalize(light-p),n),0.,1.);
  let P = projection*vec4f(p+n*(.12+.48*(1.-incidence)),1.);
  let screen=P.xy/P.w*vec2f(.5,-.5)+.5;
  if(any(screen<vec2f(0.)) || any(screen>vec2f(1.))) { return 1.; }
  let radius = fract(52.982*fract(dot(pixel+state.x*vec2f(5.59,1.37),vec2f(.06711056,.00583715))));
  let theta = 6.283185*fract(dot(pixel,vec2f(.754877666,.56984029))+state.x*.618);
  let offset = sqrt(radius)*vec2f(sin(theta),cos(theta));
  let texel = vec2i(screen*dim + offset*state.y);
  let depth = textureLoad(depths, texel, 0);
  let bias = .000018+(.000065+.00012*state.y)*(1.-incidence);
  return step(P.z/P.w-bias,depth);
}
