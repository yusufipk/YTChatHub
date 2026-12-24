// From the repository root, with GLM, libwebp and optional OpenMP:
// c++ -O3 -fopenmp -std=c++17 scripts/sunset.cpp -lwebp -o "$TMPDIR/sunset"
// (cd client/public/voyage && "$TMPDIR/sunset")
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <glm/glm.hpp>
#include <memory>
#include <random>
#include <stdexcept>
#include <vector>
#include <webp/encode.h>

using C = glm::vec3;
using P = glm::vec2;
using glm::mix;
using glm::smoothstep;
using std::abs;
using std::max;
using std::min;
constexpr int W = 1920, H = 1080;
constexpr float sx = 900, sy = 535;
C rgb(unsigned v) { return C((v >> 16) & 255, (v >> 8) & 255, v & 255); }
float sat(float x) { return glm::clamp(x, 0.f, 1.f); }
float sq(float x) { return x * x; }
float hill(float x) { return expf(-x * x); }
std::mt19937 gen(7284);
float randf(float a = 0, float b = 1) { return mix(a, b, float(gen()) / 4294967296.f); }
float hash(int x, int y) {
  unsigned k = unsigned(x) * 23336489u + unsigned(y) * 92691857u;
  k = (k ^ (k >> 15)) * 0x7feb352du;
  k = (k ^ (k >> 16)) * 0x846ca68bu;
  return (k & 65535u) / 65536.f - .5f;
}
float noise(float x, float y) {
  int i = floorf(x), j = floorf(y);
  float u = smoothstep(0.f, 1.f, x - i), v = smoothstep(0.f, 1.f, y - j);
  return mix(mix(hash(i, j), hash(i + 1, j), u), mix(hash(i, j + 1), hash(i + 1, j + 1), u), v);
}
float fb(float x, float y) {
  float v = 0, w = .6f;
  for (int n = 0; n < 6; n++) {
    v += noise(x, y) * w;
    float q = 1.79f * x + 1.13f * y;
    y = 1.13f * x - 1.79f * y;
    x = q;
    w *= .54f;
  }
  return v;
}
struct Pixel {
  C c = C(0);
  float a = 0;
  void paint(C color, float amount = 1) {
    c = mix(c, color, amount);
    a = mix(a, 1.f, amount);
  }
};
std::vector<Pixel> im(W *H);
void save(const char *name, int x = 0, int y = 0, int width = W, int height = H) {
  std::vector<uint8_t> buf(width * height * 4);
  for (int k = 0; k < width * height; k++) {
    Pixel &p = im[(y + k / width) * W + x + k % width];
    C c = p.c / max(.0001f, p.a) + hash(k % W, k / W) * 4.f;
    for (int i = 0; i < 3; i++)
      buf[k * 4 + i] = glm::clamp(c[i] + .5f, 0.f, 255.f);
    buf[k * 4 + 3] = 255 * p.a + .5f;
    p = Pixel();
  }
  uint8_t *raw = nullptr;
  size_t n = WebPEncodeRGBA(buf.data(), width, height, width * 4, 94, &raw);
  std::unique_ptr<uint8_t, decltype(&WebPFree)> data(raw, WebPFree);
  if (!n)
    throw std::runtime_error("WebP encoding failed");
  FILE *out = fopen(name, "wb");
  if (!out)
    throw std::runtime_error(name);
  size_t count = fwrite(raw, 1, n, out);
  if (fclose(out) || count != n)
    throw std::runtime_error(name);
  fprintf(stderr, "%s %zu KB\n", name, n / 1024);
}
void oval(float x, float y, float w, float h, C color, float opacity = 1) {
  for (int j = max(0, int(y - h)); j <= min(H - 1, int(y + h)); j++) {
    float a = w * sqrtf(max(0.f, 1 - sq((j - y) / h)));
    for (int i = max(0, int(x - a)); i <= min(W - 1, int(x + a + 1)); i++)
      im[j * W + i].paint(color, opacity * sat(a + .5f - abs(i - x)));
  }
}
void line(P a, P b, float width, C color, float opacity = 1) {
  P d = b - a;
  for (int j = max(0, int(min(a.y, b.y) - width - 1)); j <= min(H - 1, int(max(a.y, b.y) + width + 1)); j++)
    for (int i = max(0, int(min(a.x, b.x) - width - 1)); i <= min(W - 1, int(max(a.x, b.x) + width + 1));
         i++) {
      P r = P(i, j) - a;
      float dist = length(r - d * sat(dot(r, d) / max(dot(d, d), .00001f)));
      im[j * W + i].paint(color, sat(.5f + width * .5f - dist) * opacity);
    }
}
void sky() {
#pragma omp parallel for
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      float dx = x - sx, dy = y - sy, r = sqrtf(dx * dx + dy * dy);
      float u = y + .00009f * sq(dx) + fb(x * .001f, y * .004f) * 45;
      C c = mix(rgb(0x05243c), rgb(0x3a859e), smoothstep(-90.f, 365.f, u));
      c = mix(c, rgb(0xf79983), smoothstep(247.f, 547.f, u));
      c = mix(c, rgb(0xffd291), smoothstep(520.f, 684.f, u));
      float wisps = fb(x * .002f, (u + fb(x * .008f, y * .014f) * 21) * .021f);
      float veil = smoothstep(.06f, .4f, wisps) * smoothstep(30.f, 490.f, u);
      c = mix(c, rgb(0xffdcac), veil * .82f);
      float angle = atan2f(dx, -dy);
      float ray = fb(angle * 21, 1) * .29f;
      c = mix(c, rgb(0xff944c), sat(hill(r / 549) * (.74f + ray)));
      c += C(68, 81, 25) * hill(r / 315) + C(60, 55, 50) * hill(r / 148);
      c += C(28, 36, 76) * hill(r / 88);
      c = mix(c, rgb(0xffffef), 1.f - smoothstep(65.f, 67.f, r));
      im[y * W + x].paint(c);
    }
}
// Each bank has a continuous relief field. Smaller puffs sit on the shoulders
// of larger ones. Warp the relief before taking derivatives for the lighting.
struct Bank {
  std::vector<float> depth = std::vector<float>(W * H);
  void puff(float x, float y, float z, float w, float h) {
    for (int j = max(0, int(y - h)); j <= min(H - 1, int(y + h)); j++) {
      float v = 1 - sq((y - j) / h);
      for (int i = max(0, int(x - w)); i <= min(W - 1, int(x + w)); i++) {
        float t = v - sq((x - i) / w);
        if (t < 0)
          continue;
        float &d = depth[j * W + i];
        float p = z + sqrtf(t) * h;
        if (d > 0)
          p = max(d, p) + sq(max(0.f, 1 - abs(d - p) / 10)) * 2.5f;
        d = p;
      }
    }
  }
  void pile(float x, float y, float z, float r, int level) {
    puff(x, y, z, 1.26f * r, r);
    if (!level)
      return;
    for (int i = 0; i < 6; i++) {
      float t = randf(-3.34f, .25f);
      pile(x + cosf(t) * r * .98f, y + sinf(t) * r * .74f, z + randf(.18f, .77f) * r, r * randf(.26f, .49f),
           level - 1);
    }
  }
  void draw(float base, float shade) {
    std::vector<float> field(W * H);
#pragma omp parallel for
    for (int j = 1; j < H - 1; j++)
      for (int i = 1; i < W - 1; i++) {
        float a = fb(i * .022f, j * .023f), b = fb(i * .025f, j * .023f + 65);
        float x = glm::clamp(i + a * 24, 0.f, W - 1.01f), y = glm::clamp(j + b * 23, 0.f, H - 1.01f);
        int k = int(y) * W + int(x);
        float d = mix(mix(depth[k], depth[k + 1], x - int(x)),
                      mix(depth[k + W], depth[k + W + 1], x - int(x)), y - int(y));
        if (d > 0)
          field[j * W + i] = d + 3 * a + 2 * b;
      }
#pragma omp parallel for
    for (int j = 1; j < H - 1; j++)
      for (int i = 1; i < W - 1; i++) {
        int k = j * W + i;
        float d = field[k];
        if (d <= 0)
          continue;
        C normal = normalize(C(field[k - 1] - field[k + 1], field[k - W] - field[k + W], 3.6f));
        float light = dot(normal, normalize(C(sx - i, -190, -85)));
        float glow = hill((sx - i) / 485) * hill((j - sy) / 238);
        float height = sat(.54f + (base - j) / 178 + (d - 85) * .002f);
        C shadow = mix(rgb(0x484775), rgb(0xfa8986), sat(.78f - shade + glow * .65f));
        C rose = mix(rgb(0xd97b90), rgb(0xffb176), glow);
        C color = mix(shadow, rose, .7f * height);
        color = mix(color, rgb(0xffc586), sat(height * (.4f + light * .76f) + glow * .35f));
        color += C(80, 50, 27) * smoothstep(.34f, 1.f, light) * height;
        color += C(74, 64, 49) * glow;
        im[k].paint(color, sat(d * .18f));
      }
  }
};
void clouds() {
  for (int n = 0; n < 4; n++) {
    float base = 674 + 115 * n;
    Bank b;
    for (float x = -95; x < W + 135; x += randf(42, 90)) {
      float wing = powf(abs(x - sx) / 1100, 2.f);
      float y = base + randf(-22, 21) - wing * 130;
      float r = randf(34, 69) + wing * randf(25, 110) + n * 17;
      b.pile(x, y, 1, r, 3);
      b.puff(x, y + 91, 1, 142, 121);
    }
    b.draw(base, n * .17f);
  }
  for (int j = 0; j < H; j++) {
    im[j * W] = im[j * W + 1];
    im[j * W + W - 1] = im[j * W + W - 2];
  }
  for (int i = 0; i < W; i++)
    im[W * (H - 1) + i] = im[W * (H - 2) + i];
}
// Local island coordinates keep the vegetation, rocks and architecture at the
// same scale. A warm aerial veil separates the smaller islands from the mill.
struct Island {
  float cx, cy, s, air;
  C fog;
  C haze(C c) const { return mix(c, fog, air); }
  void tree(float x, float y, float tall) {
    float width = tall * randf(.13f, .28f);
    line({x, y}, {x, y - tall * .75f}, width * .2f, haze(rgb(0x473137)));
    for (int i = 0; i < 45; i++) {
      float u = 1 - i / 45.f;
      float w = width * sqrtf(u) * (.3f + .7f * sinf(u * 2.9f));
      float v = randf(-1, 1);
      C col = mix(rgb(0x17393e), rgb(0x567140), sat(.72f - u * .65f - v * .44f));
      if (v < -.48f || u < .14f)
        col += C(96, 63, 4) * (1.f - u * .4f);
      oval(x + w * v * .61f, y - tall * (1 - u * .82f), max(.62f, w * .54f), max(.7f, tall * .071f),
           haze(col));
    }
  }
  void mill(float x, float y) {
    auto point = [&](float u, float v) { return P(x + u * s, y + v * s); };
    auto stroke = [&](P a, P b, float w, int col) { line(a, b, w * s, haze(rgb(col))); };
    for (int i = 0; i < 101; i++) {
      float w = 29 - i * .124f;
      P a = point(-w, -i), b = point(w, -i);
      stroke(a, b, 2, 0x713a38);
      stroke(a, point(w * .28f, -i), 1.8, 0xd98550);
      stroke(a, point(-w * .4f, -i), 1.8, 0xffdc80);
      if (i % 9 == 0)
        stroke(a, point(-w * .2f, -i), .55f, 0xd1894c);
    }
    for (int i = 0; i < 30; i++) {
      float w = 24 * sqrtf(1 - i / 30.f) - i * .13f;
      stroke(point(-w, -100 - i), point(w, -100 - i), 1.7f, 0x4b3041);
      stroke(point(-w, -100 - i), point(-w * .25f, -100 - i), 1.7f, 0xc54624);
      stroke(point(-w, -100 - i), point(-w * .81f, -100 - i), 1.7f, 0xff9b36);
    }
    stroke(point(0, -126), point(0, -142), 2, 0x583439);
    stroke(point(1, -141), point(23, -138), 4, 0xb63829);
    stroke(point(-25, -100), point(25, -100), 3.8f, 0x442b31);
    for (int i : {13, 54, 83}) {
      stroke(point(-4, -i + 4), point(-4, -i - 5), 9, 0x422730);
      stroke(point(-4, -i + 3), point(-4, -i - 4), 5, 0xffb333);
      stroke(point(-5, -i + 2), point(-5, -i - 4), 2, 0xffe780);
    }
    for (int i = -36; i <= 36; i += 6)
      stroke(point(i, -32), point(i, -43), 1.8, 0x432231);
    for (int i : {32, 42})
      stroke(point(-37, -i), point(37, -i), i == 32 ? 4 : 1.5f, 0x5b3034);
  }
  P hub() const { return P(cx - 23 * s, cy - 110 * s); }
  void blades() {
    P hub = this->hub() - .5f;
    auto stroke = [&](P a, P b, float w, int col) { line(a, b, w * s, haze(rgb(col))); };
    for (int i = 0; i < 4; i++) {
      float a = .56f + i * 1.57079633f;
      P dir = P(cosf(a), sinf(a)) * s, n(-dir.y, dir.x);
      auto q = [&](float d, float w) { return hub + dir * d + n * w; };
      for (int k = 1; k < 16; k++)
        stroke(q(35, k), q(95, k), 1.8f, k < 13 ? 0xffc568 : 0xb33c24);
      for (int k = 29; k <= 95; k += 6)
        stroke(q(k, 0), q(k, 16), 1.25f, 0x753633);
      stroke(hub, q(96, 0), 4, 0x4d2931);
      stroke(q(28, 16), q(96, 16), 2, 0x502b32);
    }
    oval(hub.x, hub.y, 7 * s, 7 * s, haze(rgb(0x462531)));
    oval(hub.x - 2 * s, hub.y - s, 3 * s, 3 * s, haze(rgb(0xffb435)));
  }
  float rim(float x) {
    return cy + s * (13 * sq(x) - 7 + 5 * sin(5 * x) + 9 * fb(7 * x, cy) -
                     (1 - s) * 50 * hill((x - .43f * sinf(cx)) / .51f));
  }
  void draw(bool windmill = false) {
    for (int i = max(0, int(cx - 166 * s)); i < min(W, int(cx + 166 * s)); i++) {
      float u = (i - cx) / (166 * s);
      float y = rim(u);
      for (int j = max(0, int(y - 4 * s)); j < min(H, int(y + 215 * s)); j++) {
        float v = (j - y) / s;
        float p = u + v * .00055f + .043f * fb(u * 5, v * .03f) + .012f * noise(u * 64, v * .2f);
        float h = (1 - abs(p)) * (147 + 114 * noise(p * 7, cy)) + 44 * noise(p * 17, cy) +
                  24 * fb(p * 30, v * .045f);
        if (v > h + 12)
          continue;
        float ridge = fb(p * 18 + v * .005f, v * .021f), mineral = fb(p * 102, v * .2f);
        float l = sat(.2f - p * .61f + ridge * 1.17f + mineral * .54f - .22f * sat(v / 92));
        C c = mix(rgb(0x251e39), rgb(0xb15442), l * l);
        c += C(90, 70, 20) * sat(-p * 2 - 1.02f + ridge * 1.21f) * sat(1 - v / 84);
        c += C(47, 21, 21) * sat(v / 139);
        float sod = 8 + 21 * noise(p * 15, cy) + 42 * sq(fb(p * 70, v * .063f));
        if (v < sod) {
          c = mix(rgb(0x254536), rgb(0xf4af39), sat(.76f - p * .26f - v * .06f + ridge + mineral));
          if (v < .3f)
            c += C(27, 35, 27);
        }
        im[j * W + i].paint(haze(c));
      }
    }
    for (int i = 0; i < 54; i++) {
      float u = randf(-1, 1);
      float h = randf(16, 51) * (1 + .38f * cosf(10 * u)) * (1 + (1 - s) * .8f * sinf(cx + u * 4));
      tree(cx + u * 153 * s, rim(u) + s * 2, h * s);
    }
    if (windmill)
      mill(cx - 23 * s, cy - 7 * s);
    for (int i = 0; i < 21; i++) {
      float u = randf(-.95f, .95f);
      if (windmill && abs(u + .15f) < .23f)
        continue;
      tree(cx + u * 158 * s, rim(u) + randf(0, 8) * s, s * randf(15, 68));
    }
    for (int i = 0; i < 830; i++) {
      float u = randf(-1, 1);
      float y = randf(0, 20);
      C c = mix(rgb(0x1e403a), rgb(0xd0ac28), sat(1 - y / 13 + randf(-.24f, .23f) - .32f * u));
      if (randf() < .08f)
        c += C(148, 63, 18);
      oval(cx + u * 161 * s, rim(u) + s * y, s * randf(1, 6), s * randf(.9, 3.1), haze(c));
    }
    for (float u : {-.68f, -.51f, .48f}) {
      if (!windmill && (u < 0) != (cx < sx))
        continue;
      float width = (u < -.6f ? 31.f : u < 0 ? 5.f : 12.f) * s;
      float height = (u < -.6f ? 286.f : 216.f) * s;
      float x = cx + 162 * s * u, y = rim(u) + 5 * s;
      for (int j = 0; j < height && j + y < H; j++) {
        float v = j / height;
        float curve = (v * v * 32 - sqrtf(v) * 9) * s;
        float w = width * (1 + v * v * .36f);
        for (int i = max(0, int(x + curve - w)); i < min(W, int(x + curve + w)); i++) {
          float t = (i - x - curve) / w + fb(i * .1f, j * .026f) * v * .48f;
          if (abs(t) > .49f)
            continue;
          float ray = noise(t * 14, j * .009f) + .62f * noise(t * 24, j * .019f);
          C c = mix(rgb(0x47829a), rgb(0xfff6bc), sat(.64f + ray - t * .62f));
          c += C(62, 48, 35) * hill(v / .08f);
          im[int(y + j) * W + i].paint(haze(c), sat(1.07f + ray * .44f - v * v * 1.24f));
        }
      }
    }
  }
};
void islands() {
  Island{250, 625, .42f, .52f, rgb(0xffac91)}.draw();
  Island{520, 687, .19f, .64f, rgb(0xffba87)}.draw();
  Island{694, 607, .34f, .42f, rgb(0xffb377)}.draw();
  Island{1539, 591, .21f, .59f, rgb(0xffb786)}.draw();
  Island{1720, 455, .46f, .5f, rgb(0xffac91)}.draw();
  Island mill{1179, 556, 1, .075f, rgb(0xffbd84)};
  mill.draw(true);
  save("sunset-mid.webp");
  mill.blades();
  save("sunset-blades.webp", int(mill.hub().x) - 101, int(mill.hub().y) - 101, 202, 202);
}
float path(float x) { return 966 + 33 * sinf((x - 1020) * .004f) + 9 * sinf(x * .009f); }
float crest(float x) {
  return min(path(x) - 79 + fb(x * .013f, 7) * 24,
             905 + 17 * sinf((x - 1070) * .007f) - 62 * sq((x - 956) / 980) + fb(x * .011f, 6) * 29);
}
void flowers(P start, float h, C c) {
  P end = start + P(.26f * h, -h);
  line(start, end, 1.7f, rgb(0x526532));
  float r = 1.5f + .059f * h;
  for (int i = 0; i < 6; i++) {
    float t = i * 1.0472f + .3f;
    P p = end + P(cosf(t), sinf(t) * .64f) * r;
    oval(p.x, p.y, r * .68f, r * .62f, c + randf(-14, 13));
  }
  oval(end.x, end.y, r * .61f, r * .4f, rgb(0xfca633));
}
void front() {
#pragma omp parallel for
  for (int x = 0; x < W; x++) {
    float start = crest(x);
    for (int y = int(start); y < H; y++) {
      float t = y - start, d = y - path(x), grain = fb(x * .026f, y * .13f), rock = fb(x * .09f, y * .35f);
      float lighting = hill(t / 99);
      C grass = mix(rgb(0x103039), rgb(0x95a031), sat(lighting * .93f + grain + .4f * rock));
      grass += hill(t / 20) * C(96, 63, 17);
      C sand = mix(rgb(0x934431), rgb(0xffce74), sat(.71f + grain * .86f + .26f * rock - .28f * abs(d) / 50));
      float dirt = smoothstep(-19.f, 12.f, 56 - abs(d) + grain * 39 + rock * 22);
      im[y * W + x].paint(mix(grass, sand, dirt));
    }
  }
  for (int i = 0; i < 1800; i++) {
    float x = randf(0, W), d = randf(-55, 56), y = path(x) + d, r = randf(.8f, 5.f);
    oval(x, y, r, r * .38f, rgb(0x612b33), .33f);
    oval(x, y - 1, r * .85f, r * .32f, rgb(0xffda84), .72f);
  }
  for (int j = 825; j < H + 65; j++) {
    for (int i = 0; i < 181; i++) {
      float x = randf(-17, W), y = j + randf(), t = y - crest(x);
      float d = abs(y - path(x));
      if (t < 0 || d + noise(x * .032f, y * .042f) * 27 < 47)
        continue;
      float edge = sat((d - 43) / 73);
      float sun = hill(t / 62) * (.79f + .17f * sinf(x * .008f));
      float clump = noise(x * .025f, y * .048f);
      float h = randf(3, 17) * (1.f + edge * 2.65f + clump);
      P root(x, y), tip(x + h * .35f, y - h);
      C c =
          mix(rgb(0x0a2333), rgb(0xa6ad2f), sat(randf(.03f, .49f) + sun * .57f + clump * .51f + .27f * edge));
      c += C(93, 53, 18) * sun;
      if (randf() < .058f)
        c += C(85, 54, 11);
      line(root, tip, randf(1.4f, 3.9f), c);
      line(tip, tip + P(h * .19f, -h * .19f), 1.1f, c + C(22, 14, 0));
      if (randf() < .011f && d > 62) {
        float k = randf();
        flowers(root, h * 1.86f + 6, k < .46f ? rgb(0xffedb4) : k < .72f ? rgb(0xfc6041) : rgb(0xffb724));
      }
    }
  }
}
int main() {
  sky();
  clouds();
  save("sunset-sky.webp");
  islands();
  front();
  save("sunset-front.webp");
}
