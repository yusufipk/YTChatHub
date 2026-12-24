// Regenerate from the repository root with GLM, libwebp and OpenMP.
// nice -n 10 ionice -c 3 c++ -std=c++17 -O3 -fopenmp scripts/orbit.cpp -lwebp -o "$TMPDIR/orbit"
// (cd client/public/voyage && nice -n 10 ionice -c 3 "$TMPDIR/orbit")
#include <cmath>
#include <cstdio>
#include <glm/glm.hpp>
#include <memory>
#include <stdexcept>
#include <vector>
#include <webp/encode.h>
using namespace glm;
using V = vec2;
using C = vec3;
constexpr int W = 1920, H = 1080;
float sat(float a) { return clamp(a, 0.f, 1.f); }
float sq(float a) { return a * a; }
float bell(float x) { return expf(-sq(x)); }
float glow(V p) { return expf(-dot(p, p)); }
float hash(int a, int b) {
  unsigned h = unsigned(a) * 0x8da6b343u + unsigned(b) * 0xd8163841u;
  h = (h ^ (h >> 16)) * 0x7feb352du;
  h = (h ^ (h >> 15)) * 0x846ca68bu;
  return ((h ^ (h >> 16)) & 65535) / 65535.f;
}
float noise(V p) {
  ivec2 i = floor(p);
  V w = fract(p);
  w = w * w * (3.f - 2.f * w);
  return mix(mix(hash(i.x, i.y), hash(i.x + 1, i.y), w.x),
             mix(hash(i.x, i.y + 1), hash(i.x + 1, i.y + 1), w.x), w.y) -
         .5f;
}
float clouds(V p, int n = 7) {
  float f = 0, k = .68f;
  for (int i = 0; i < n; ++i) {
    f += k * noise(p);
    p = mat2(1.62f, 1.24f, -1.24f, 1.62f) * p + V(8, 15);
    k *= .53f;
  }
  return f;
}
struct Pixel {
  C c = C(0);
  float a = 0;
  void over(C color, float alpha = 1) {
    c = mix(c, color, alpha);
    a = mix(a, 1.f, alpha);
  }
};
template <class F> void render(const char *name, F shade, int samples = 2) {
  std::vector<uint8_t> buf(W * H * 4);
#pragma omp parallel for schedule(dynamic, 8)
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      C c(0);
      float a = 0;
      for (int j = 0; j < samples; j++)
        for (int i = 0; i < samples; i++) {
          Pixel p = shade(V(x, y) + (V(i, j) + .5f) / float(samples));
          c += p.c;
          a += p.a;
        }
      c = clamp(c / max(.00001f, a) + hash(x, y), 0.f, 255.f);
      int b = 4 * (y * W + x);
      for (int k = 0; k < 3; k++)
        buf[b + k] = uint8_t(c[k]);
      buf[b + 3] = roundf(sat(a / sq(samples)) * 255);
    }
  uint8_t *data = nullptr;
  size_t size = WebPEncodeRGBA(buf.data(), W, H, W * 4, 94, &data);
  if (!size)
    throw std::runtime_error("Cannot encode");
  std::unique_ptr<uint8_t, decltype(&WebPFree)> image(data, WebPFree);
  auto f = fopen(name, "wb");
  if (!f)
    throw std::runtime_error("Cannot open output");
  size_t wrote = fwrite(data, 1, size, f);
  if (fclose(f) != 0 || wrote != size)
    throw std::runtime_error("Cannot write");
  fprintf(stderr, "%s %zu KB\n", name, size / 1024);
}

C stars(V p, float span, float power) {
  ivec2 cell = floor(p / span);
  int a = cell.x + int(span), b = cell.y;
  V d = (fract(p / span) - .16f - .68f * V(hash(a + 555, b), hash(a - 68, b + 5))) * span;
  float brightness = powf(hash(a, b), 3.f);
  C tint = mix(C(110, 186, 255), C(247, 243, 255), hash(a, b + 23));
  if (hash(a, b - 6) > .83f)
    tint = C(255, 196, 148);
  float r = .37f + span * .007f;
  float s = glow(d / r) + .13f * glow(d / (r * 3.f));
  if (span > 100 && brightness > .39f) {
    s += .078f * glow(d / 10.f) + .038f * glow(d / 24.f);
    s += .45f * (glow(d / V(9, .55f)) + glow(d / V(.62f, 11)));
  }
  return tint * s * brightness * power;
}
Pixel sky(V p) {
  float x = p.x, y = p.y;
  float dark = smoothstep(870.f, 1180.f, x) * (1.f - smoothstep(200.f, 640.f, y));
  float clock = glow((p - V(500, 515)) / V(320, 310));
  V q = p * V(.0025f, .0045f);
  V warp(clouds(q), clouds(q + 24.f));
  float detail = clouds(q * 2.4f + warp * 2.f);
  float turbulence = clouds(q + warp * .8f + detail * .22f + 7.f, 8);
  float center = y - 47 - .000245f * sq(x) - 106.f * sinf(x * .008f + 1.6f);
  float d = center + warp.x * 368.f + turbulence * 206.f + detail * 66.f;
  float gas = bell(d / 240) + .62f * bell(d / 86) + .34f * bell(d / 26);
  float lane = smoothstep(-.27f, .13f, turbulence - .58f * detail);
  C c = mix(C(5, 7, 30), C(32, 25, 87), sat(y / 880));
  C tint = mix(C(27, 88, 179), C(109, 39, 172), smoothstep(-.3f, .29f, warp.y + .17f * sinf(x * .007f)));
  C fire = mix(C(85, 221, 255), C(255, 123, 152), smoothstep(-.15f, .25f, warp.y));
  float strength = gas * (.25f + .87f * lane) * (.5f + detail * .85f);
  c += (tint * strength + fire * sq(strength) * .46f + C(32, 25, 82) * sat(.4f + turbulence)) *
       (1 - .85f * dark) * (1 - .82f * clock);
  c += C(115, 38, 59) * glow((p - V(980, 635)) / V(530, 308));
  c += C(22, 112, 165) * glow((p - V(1700, 836)) / V(295, 225));
  c += C(175, 66, 107) * glow((p - V(462, 943)) / V(492, 152)) * (.9f + .47f * detail);
  c += C(151, 65, 13) * glow((p - V(579, 860)) / V(267, 48));
  c += stars(p, 8, 1.1f) + stars(p, 26, 1.2f) + stars(p, 67, 1.25f) + stars(p, 144, 1.6f);
  return {c, 1};
}

const V center(1228, 662);
constexpr float R = 238;
const C key = normalize(C(-.85f, -.77f, -.22f));
const mat2 plane(.9553365f, .2955202f, -.2955202f, .9553365f);
constexpr float tilt = .226f;
const C pole(plane[0].y * .974f, plane[1].y * .974f, -tilt);

void world(Pixel &px, V p, V origin, float radius, bool giant) {
  V d = (p - origin) / radius;
  float r = length(d), side = sat(dot(d, V(key)));
  C warm(255, 151, 86);
  if (r >= 1) {
    float gap = (r - 1) * radius;
    float f = expf(-gap / (.1f * radius)) * .65f + expf(-gap / 2.7f) * .6f;
    px.over(mix(C(80, 69, 200), warm, side), sat(f * (.16f + .74f * side)));
    return;
  }
  C n(d, sqrtf(1 - r * r));
  float sun = dot(n, key);
  float l = sqrtf(sat(sun));
  C c;
  if (giant) {
    float lat = dot(pole, n);
    V coords((plane * d).x, lat);
    float storm = glow((coords - V(-.38f, -.52f)) / V(.18f, .078f));
    float v = lat + .037f * clouds(coords * 5.f) + .023f * clouds(coords * 19.f) + .038f * storm;
    float layers = clouds(V(coords.x * 2.f, v * 15.f)) + .32f * clouds(V(coords.x * 9.f, v * 82.f));
    float band = sat(.5f + 1.54f * layers + .2f * cosf(v * 19.f));
    C base = mix(C(126, 49, 133), C(255, 140, 52), band);
    base = mix(base, C(255, 220, 105), sat(4.f * (band - .69f) + storm));
    c = C(19, 16, 61) + C(31, 17, 58) * sat(.6f + sun) + base * l;
    c += C(155, 57, 20) * bell((sun - .09f) / .22f);
    c += C(31, 69, 157) * sq(sat(dot(n, normalize(C(.8f, .65f, .24f)))));
    c += C(17, 8, 24) * layers;
  } else {
    float f = clouds(d * 4.f) + clouds(d * 20.f) * .45f;
    float pits = 0;
    for (float scale : {1.7f, 4.4f, 10.f}) {
      V patch = (d + radius) * scale;
      ivec2 tile = floor(patch);
      V u = fract(patch) - .5f - .23f * (V(hash(tile.x, tile.y + 199), hash(tile.x + 103, tile.y)) - .5f);
      float rad = .075f + .238f * hash(tile.x, tile.y);
      float rim = length(u) / rad;
      float relief = sat(dot(u, V(-.85f, -.88f)) / rad + .5f) - .5f;
      pits += relief * (.49f * bell((rim - 1.f) / .21f) - .75f * bell((rim - .58f) / .4f)) -
              .12f * bell(rim / .6f);
    }
    c = C(19, 15, 50) + C(225, 150, 114) * l * (.83f + .65f * f + pits) + C(35, 36, 99) * sq(sat(n.y));
  }
  float limb = 1.f - n.z;
  c += mix(C(45, 77, 179), C(255, 215, 152), side) * powf(limb, 3.4f);
  c += C(119, 86, 50) * sq(side) * powf(limb, 1.5f);
  px.over(c);
}

Pixel orbit(V p) {
  Pixel px;
  V q = plane * (p - center);
  V ring(q.x, q.y / tilt);
  float r = length(ring);
  world(px, p, center, R, true);
  // The far half of the ring vanishes behind the globe. Test the remaining points for its shadow.
  if (r > 283 && r < 545 && (q.y > 0 || length(q) > R)) {
    float density = clouds(V(r * .103f, 36), 4);
    float body = smoothstep(307.f, 363.f, r) * (1 - smoothstep(454.f, 464.f, r));
    body += .74f * smoothstep(468.f, 471.f, r) * (1 - smoothstep(507.f, 519.f, r));
    body += .62f * bell((r - 530) / 1.8f) + .39f * bell((r - 303) / 4);
    body *= 1 - .83f * bell((r - 409) / 3) - .64f * bell((r - 486) / 2);
    C point(p - center, ring.y * .974f);
    float t = max(0.f, -dot(key, point));
    float shade = smoothstep(R - 4, R + 8, length(point + key * t));
    float f = sat(.52f + ring.y / 920.f + 1.35f * density);
    C color = mix(C(124, 77, 159), C(255, 222, 144), f);
    color = mix(C(56, 49, 106) + C(68, 50, 90) * density, color, shade);
    color += C(76, 57, 93) * bell((r - 460) / 3.f);
    px.over(color, sat(body * (.85f + .86f * density)));
  }

  world(px, p, V(805, 361), 36, false);
  world(px, p, V(1713, 688), 61, false);
  world(px, p, V(1793, 638), 11, false);
  V flare = p - V(1045, 510);
  float halo = glow(flare / 101.f) * .44f + glow(flare / 23.f) * .62f;
  px.over(C(255, 142, 67), sat(halo));
  px.over(C(255, 248, 207),
          sat(glow(flare / 11.f) * 2.f + .4f * glow(flare / V(126, 1.5f)) + .2f * glow(flare / V(14, 37))));
  return px;
}

// Concave bowls with raised rims and fractured ejecta on the outward slope.
float crater(V p, float radius, float displacement) {
  float d = length(p) / radius;
  if (d > 1.65f)
    return 0;
  d += displacement * sat(d);
  return radius *
         (.092f * bell((d - .91f) / .126f) - .27f * sat(1 - sq(d / .93f)) + .028f * bell((d - 1.05f) / .31f));
}
float rock(V p, float span) {
  V r = p / span;
  ivec2 cell = floor(r);
  float size = hash(cell.x + 244, cell.y);
  V center = V(hash(cell.y, cell.x), hash(cell.x + 894, cell.y));
  V d = (fract(r) - .32f - .36f * center);
  float cut = max(abs(d.y), abs(d.x) - .32f * d.y);
  cut = max(cut, abs(d.x + d.y) * .72f);
  cut = max(cut, abs(d.y - d.x) * .83f);
  return span * sat((.185f * size - cut) * 12) * (.14f - d.x * .29f) * smoothstep(.52f, .92f, size);
}

float ground(V p) {
  float x = p.x, z = p.y;
  float wide = clouds(p * .003f);
  float texture = clouds(p * .032f, 5);
  float coarse = noise(p * .08f);
  float distant = 1 - smoothstep(-470.f, -200.f, z);
  float sides = smoothstep(290.f, 950.f, abs(x - 1120));
  float peaks = (.086f + .914f * sides) * distant;
  float ridge = abs(clouds(p * .009f) + .23f * noise(p * .013f));
  float h = peaks * (126 + wide * 193 - ridge * 133 + 23 * texture);
  h -= 39 * distant * (1 - sides);
  h += 22 * wide + texture * 2.9f + coarse * 1.25f;
  float delta = texture * .112f;
  h += crater(p - V(371, 295), 194, delta);
  h += crater(p - V(1655, 213), 90, delta);
  h += crater(p - V(863, 456), 68, delta);
  h += crater(p - V(815, -58), 106, delta);
  h += crater(p - V(1248, 65), 41, delta);
  h += crater(p - V(550, -174), 65, delta);
  h += crater(p - V(1851, 525), 180, delta);
  h += crater(p - V(86, -45), 69, delta);
  float boulder = rock(p + V(166, 71), 368) * 1.42f;
  h += boulder * smoothstep(590.f, 875.f, abs(x - 935)) * smoothstep(-30.f, 110.f, z) * (1 + texture * .27f);
  float bare = glow((p - V(1408, 254)) / V(236, 152)) + glow((p - V(960, 52)) / V(159, 127));
  float pile = rock(p + 13.f, 49) + rock(p - 21.f, 17) + rock(p, 8);
  pile += rock(p + 94.f, 194) * sides * 1.42f;
  return h + pile * (1 - .99f * bare) * (1 + texture * .43f);
}

// Sweep shadows along the light rays, then project ridges from the closest to the farthest.
void foreground() {
  constexpr int D = 1220;
  std::vector<float> height(W * D), shadow(W * D);
#pragma omp parallel for schedule(dynamic, 8)
  for (int z = 0; z < D; z++)
    for (int x = 0; x < W; x++)
      height[z * W + x] = ground(V(x, z - 510));
  for (int z = 0; z < D; z++)
    for (int x = 0; x < W; x++) {
      int i = z * W + x;
      shadow[i] = (z > 0 && x > 1) ? max(height[i], shadow[i - W - 2] - .55f) : height[i];
    }
  std::vector<Pixel> surface(W * H);
#pragma omp parallel for schedule(dynamic, 8)
  for (int x = 0; x < W; x++) {
    int top = H;
    for (int z = D - 2; z > 0; z--) {
      int i = z * W + x;
      float h = height[i], y = 953 + .216f * (z - 510) - h;
      if (y > top)
        continue;
      float dx = (height[i + (x < W - 1)] - height[i - (x > 0)]) * .5f;
      float dz = (height[i + W] - height[i - W]) * .5f;
      C n = normalize(C(-dx, 1, -dz));
      float light = sat(dot(n, normalize(C(-2.f, .55f, -1.f))));
      float occlusion = shadow[i] - h;
      float sun = 1 - smoothstep(.01f, 1.36f, occlusion);
      float altitude = sat((z - 220) / 820.f);
      float grain = .94f + .16f * hash(x, z) + .11f * clouds(V(x, z) * .02f);
      float bounce = sat(.4f + .53f * n.y + .31f * n.x) * (.52f + .48f * expf(-occlusion * .14f));
      float dusty = glow((V(x, z) - V(1420, 701)) / V(325, 262));
      C c = C(14, 13, 44) + C(42, 41, 96) * bounce;
      c += C(247, 125, 48) * sun * powf(light, .65f);
      c += C(42, 74, 129) * dusty * sat(bounce * 1.3f);
      c += C(42, 36, 74) * powf(sat(dot(n, normalize(C(1, .43f, .02f)))), 4.f);
      c *= grain;
      float haze = 1 - smoothstep(0.f, 364.f, float(z));
      c = mix(c, C(103, 57, 146), haze * .52f);
      c += C(103, 52, 62) * haze * bell((x - 460) / 573.f);
      c += C(28, 62, 88) * haze * bell((x - 1740) / 369.f);
      c *= 1 - (.24f + .29f * sq((x - 962) / 963.f)) * sq(altitude);
      int limit = max(0, int(y));
      while (top > limit)
        surface[--top * W + x].over(c);
    }
  }
  render("orbit-front.webp", [&](V p) { return surface[int(p.y) * W + int(p.x)]; }, 1);
}
int main() {
  render("orbit-sky.webp", sky, 1);
  render("orbit-mid.webp", orbit);
  foreground();
}
