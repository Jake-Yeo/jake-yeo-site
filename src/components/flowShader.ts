// Emission into the fluid. At rest the ribbons supply exactly the original
// light. Store optical density so pigment can accumulate and mix before
// exposure. This function only sees the fixed location of the source.
export const flowShader = `
uniform float time;
uniform vec2 sceneY;
uniform float compact;
float bell(float v) { return exp(-v*v); }
vec3 ribbonSource(vec2 uv, out vec3 pigment) {
  vec2 p = vec2(2.0*uv.x-1.0, (uv.y-1.0)*sceneY.x + sceneY.y);
  float t = time * 0.10;
  float phone = compact;
  float bank = abs(p.x);
  float mask = smoothstep(0.20,0.94,bank + 0.46*abs(p.y));
  mask *= smoothstep(-0.89,-0.50,p.y) * smoothstep(0.0,0.28,bank);
  // Leave space for the introduction, including its wider measure on phones.
  float outside = max(smoothstep(0.45,0.77,bank),smoothstep(0.31,0.71,abs(p.y)));
  float narrow = smoothstep(0.36,0.74,abs(p.y)) + 0.12*smoothstep(0.8,1.0,bank);
  float intensity = mix(0.13 + 0.87*outside, 0.15 + 0.57*narrow, phone);
  vec2 q = p;
  q.y *= mix(1.0,1.8,phone);
  float side = sign(p.x);
  q.x += 0.20*sin(q.y*2.6+t*0.7) - q.y*0.18;
  q.y += 0.14*cos(q.x*4.0-t);
  // Curl the layers at successively finer scales.
  vec2 field = q;
  for(int i=1; i<=7; i++) {
    float k = float(i);
    float freq = 2.4*k;
    field.x += (0.30/k)*sin(freq*field.y + t + 1.43*k + sin(2.3*field.x-t*0.9));
    field.y += (0.28/k)*cos(freq*field.x - t + 3.13*k + sin(2.3*field.y+t*0.6));
  }
  float d = q.x - 0.82*side + (field.x-q.x)*0.70;
  float n = field.y + field.x*0.34;
  float silk = 0.52 + 0.25*cos(n*17.) + 0.13*sin(n*39.0) + 0.10*cos(89.*n);
  float fold = d + 0.04*sin(16.0*n);
  float fibre = (0.5 + 0.5*sin(fold*94.0))*0.3 + (0.5 + 0.5*sin(d*152.0))*0.22;
  vec3 deep = vec3(0.07,0.12,0.60);
  vec3 blue = vec3(0.18,0.54,1.0);
  vec3 violet = vec3(0.59,0.25,1.0);
  vec3 hue = mix(blue,violet,0.5 + 0.5*sin(field.y*3.2 - side*1.3+t));
  vec3 c = deep*bell(d*2.8)*(0.24 + 0.5*silk);
  c += hue*bell(d*6.8)*(silk+0.35+fibre);
  c += hue*bell((d+0.21)*10.)*silk*0.43;
  c += vec3(0.58,0.88,1.0)*bell(fold*22.0)*(0.42+silk);
  c += vec3(0.86,0.52,1.)*(bell((fold-0.07)*38.)*0.83 + bell((fold+0.19)*28.)*0.56)*silk;
  c += vec3(0.03,0.05,0.14)*bell(d*1.4);
  pigment = mix(deep,hue,0.72) * (0.12 + 3.8*silk*silk*silk + fibre);
  vec3 light = intensity*(1.0-exp(-c*mask));
  return -log(max(vec3(0.001), 1.0-light));
}
`;
