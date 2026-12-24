// With GLM and libwebp, from the repository root:
// nice -n 10 ionice -c 3 c++ -std=c++17 -O3 scripts/cities.cpp -lwebp -o "$TMPDIR/cities"
// (cd client/public/voyage && nice -n 10 ionice -c 3 "$TMPDIR/cities")
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <glm/glm.hpp>
#include <memory>
#include <random>
#include <stdexcept>
#include <vector>
#include <webp/encode.h>

using C = glm::vec3;
using P = glm::vec2;
using glm::mix;
using std::abs;
using std::max;
using std::min;
constexpr int W = 1920, H = 1080;
std::vector<C> canvas(W *H);
std::mt19937 rng;
float r(float a = 0, float b = 1) { return mix(a, b, rng() / 4294967296.f); }
float sat(float a) { return glm::clamp(a, 0.f, 1.f); }
float sq(float a) { return a * a; }
float bell(float a) { return expf(-a * a); }
float ease(float a, float b, float x) {
  float t = sat((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}
C c(int v) { return C((v >> 16) & 255, (v >> 8) & 255, v & 255); }
float hash(int x, int y) {
  unsigned h = unsigned(x) * 811213939u + unsigned(y) * 227193389u;
  h = (h ^ (h >> 16)) * 0x7feb352du;
  h = (h ^ (h >> 15)) * 0x846ca68bu;
  return ((h ^ (h >> 16)) & 65535) / 65536.f - .5f;
}
float noise(float x, float y) {
  int i = floorf(x), j = floorf(y);
  float a = ease(0, 1, x - i), b = ease(0, 1, y - j);
  return mix(mix(hash(i, j), hash(i + 1, j), a), mix(hash(i, j + 1), hash(i + 1, j + 1), a), b);
}
float fb(float x, float y, int n = 6) {
  float k = .72f, v = 0;
  for (int i = 0; i < n; i++) {
    v += noise(x, y) * k;
    float u = 1.76f * x + 1.07f * y + 8;
    y = 1.07f * x - 1.76f * y + 5;
    x = u;
    k *= .55f;
  }
  return v;
}
C &pix(int x, int y) { return canvas[y * W + x]; }
void row(float x, float end, int y, C col, float a = 1) {
  if (y < 0 || y >= H)
    return;
  for (int i = max(0, int(floorf(x))); i < min(W, int(ceilf(end))); i++)
    pix(i, y) = mix(pix(i, y), col, sat(min(end, i + 1.f) - max(x, float(i))) * a);
}
void box(float x, float y, float w, float h, C col, float a = 1) {
  for (int j = max(0, int(floorf(y))); j < min(H, int(ceilf(y + h))); j++)
    row(x, x + w, j, col, sat(min(y + h, j + 1.f) - max(y, float(j))) * a);
}
void oval(float x, float y, float w, float h, C col, float a = 1) {
  for (int j = max(0, int(y - h)); j < min(H, int(y + h + 1)); j++) {
    float t = w * sqrtf(max(0.f, 1 - sq((j + .5f - y) / h)));
    row(x - t, x + t, j, col, a);
  }
}
void line(float x, float y, float u, float v, float w, C col, float a = 1) {
  int n = int(max(abs(u - x), abs(v - y))) + 1;
  for (int i = 0; i <= n; i++) {
    float t = float(i) / n;
    float z = max(.8f, w * .5f);
    oval(mix(x, u, t), mix(y, v, t), z, z, col, a * min(1.f, w));
  }
}
void taper(float x, float y, float w, float u, float v, float z, C col, float a = 1) {
  for (int j = max(0, int(y)); j < min(H, int(v)); j++) {
    float t = sat((j - y) / (v - y));
    float p = mix(x, u, t), q = mix(w, z, t);
    row(p - q, p + q, j, col, a);
  }
}
void shine(float x, float y, float w, float h, C col) {
  for (int j = max(0, int(y - 2 * h)); j < min(H, int(y + 2 * h)); j++) {
    C intensity = col * bell((j - y) / h);
    for (int i = max(0, int(x - 2 * w)); i < min(W, int(x + 2 * w)); i++)
      pix(i, j) += intensity * bell((i - x) / w);
  }
}
void light(float x, float y, float z, C col) {
  shine(x, y, z * 6, z * 5, col * .42f);
  shine(x, y, z * 2, z * 2, col * .8f);
  oval(x, y, z, z, col + C(100));
}
C gold = c(0xffa039), pink = c(0xff127c), aqua = c(0x12faff);
void sky(int seed, int top, int horizon, int cloud, float sx, float sy, float radius, C sun, float glow) {
  rng.seed(seed);
  for (int x = 0; x < W; x++)
    for (int y = 0; y < H; y++) {
      float u = x - sx, v = y - sy, d = sqrtf(u * u + v * v);
      float w = fb(x * .002f, y * .005f + seed);
      float base = y - 90 * sq(u / 980) + w * 60;
      float p = fb(x * .003f + w * .28f, y * .013f + seed + w * .87f);
      float q = fb(x * .006f, y * .026f + seed + w * .35f, 4);
      float lit = ease(0, sy, base);
      C col = mix(c(top), c(horizon), ease(-60, sy + 60, base));
      float cloudiness = ease(.04f, .27f, p + .13f * q);
      col = mix(col, c(cloud) + C(110, 73, 65) * (q + .33f) * lit, .7f * cloudiness * (.2f + .8f * lit));
      col += sun * glow * (.15f * bell(d / 600) + .37f * bell(d / 270) + .59f * bell(d / 110)) *
             (.9f + .33f * w);
      col = mix(col, sun + 34.f, ease(radius + 1, radius - 1, d) * (1 - .23f * cloudiness));
      pix(x, y) = col;
    }
}
void stars(int count) {
  for (int i = 0; i < count; i++) {
    float x = r(0, W), y = r(0, 500), z = r();
    if (z > .98f)
      light(x, y, 1.1f, c(0x9aafff));
    else
      oval(x, y, 1.2f * z, 1.2f * z, C(225), r(.15, .85));
  }
}
void pine(float x, float y, float h, C col) {
  float w = h * r(.12, .24);
  box(x - .022f * h, y - h * .85f, .044f * h, h * .85f, col * .78f);
  for (int i = 0; i < 24; i++) {
    float t = 1 - i / 24.f, py = y - h + t * h * .84f;
    float a = w * t * r(.57, 1.16);
    taper(x, py - h * .18f, 0, x, py, a, col * r(.83, 1.07));
    for (int side : {-1, 1})
      line(x, py - h * .065f, x + side * a, py + h * r(0, .04), h * .016f, col);
  }
}
void hill(float y, float high, float slope, C ridge, C bottom, float tree = 0) {
  for (int x = 0; x < W; x++) {
    float v = y + high * fb(x * .003f, y) + slope * (x - 960);
    if (tree > 0 && r() < .65f)
      pine(x, v + 5, tree * r(.38, 1.35), ridge * r(.93, 1.08));
    for (int j = max(0, int(v)); j < H; j++)
      pix(x, j) = mix(ridge, bottom, ease(v, v + 175, j));
  }
}
// The same noise drives the crags and the snow line, so the snow follows the rock.
void mountain(float peak, float y, float slope, C shade, C snow, C mist) {
  for (int x = 0; x < W; x++) {
    float dx = x - peak;
    float ridge = y + abs(dx) * slope + fb(x * .009f, y) * min(180.f, 24 + abs(dx) * .78f);
    for (int j = max(0, int(ridge)); j < min(H, int(y + 430)); j++) {
      float t = j - y, u = dx + t * mix(.56f, -.72f, ease(-33, 48, dx + 19 * fb(j * .013f, y, 3)));
      float rock = fb(u * .019f, j * .006f) + .38f * fb(u * .044f, j * .017f);
      float sun = sat(.26f + rock * 2.2f - .35f * dx / (abs(dx) + 35));
      float cover = ease(.07f, -.05f, t / 280 - .63f - rock * 1.4f);
      C col = mix(shade, snow, (.25f * sun + .75f * cover) * (.52f + .48f * sun));
      pix(x, j) = mix(col, mist, ease(30, 370, t));
    }
  }
}
void water(int y, C deep, float strength) {
  for (int j = y; j < H; j++)
    for (int i = 0; i < W; i++) {
      float d = j - y, t = d / 260;
      float v = fb(i * .032f, j * .49f, 4);
      int x = glm::clamp(int(i + v * (15 + 65 * t)), 0, W - 1);
      int h = glm::clamp(int(y - 1 - d * .92f + v * (18 + 92 * t)), 0, y - 1);
      C col = mix(deep, pix(x, h), strength * (1 - .32f * t));
      pix(i, j) = col + C(55, 53, 52) * v + C(83, 62, 35) * ease(.24f, .48f, v);
    }
}
void pavement(int y, C base, C tint, bool wet = false) {
  for (int j = y; j < H; j++)
    for (int i = 0; i < W; i++) {
      float t = float(j - y) / (H - y);
      float z = 1 + t * 2.4f, u = (i - 1090) / z;
      float n = fb(i * .038f, j * .23f, 4);
      float a = logf(z) * 4.13f, b = u / 124 + .5f * (int(a) % 2);
      float seam = min(abs(a - roundf(a)) * 51, abs(b - roundf(b)) * 160);
      C col = base + tint * (.7f - .4f * t + .55f * n + .4f * hash(floorf(a), floorf(b)));
      col += C(26) * n;
      if (wet) {
        int q = glm::clamp(int(i + 35 * n), 0, W - 1);
        int v = glm::clamp(int(y - 2 - t * 550 + 115 * n), 0, y - 1);
        col += pix(q, v) * (.48f + .39f * n);
      }
      col *= .39f + .61f * ease(.42f, 1.9f, seam + n);
      col += tint * bell((seam - 2) / .66f) * .45f;
      pix(i, j) = col;
    }
}
void finish(const char *file) {
  std::vector<uint8_t> data(W * H * 3);
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      float edge = .21f * sq((x - 960) / 960.f) + .19f * sq((y - 610) / 610.f);
      float mask = .5f * bell((x - 486) / 334.f) * bell((y - 511) / 315.f) +
                   .54f * bell((x - 1393) / 570.f) * ease(546, 264, y);
      C col = mix(pix(x, y), c(0x080e28), sat(mask + edge));
      col += hash(x, y) * 5;
      for (int k = 0; k < 3; k++)
        data[(y * W + x) * 3 + k] = glm::clamp(col[k] + .5f, 0.f, 255.f);
    }
  uint8_t *raw = nullptr;
  size_t size = WebPEncodeRGB(data.data(), W, H, W * 3, 90, &raw);
  std::unique_ptr<uint8_t, decltype(&WebPFree)> image(raw, WebPFree);
  if (!size)
    throw std::runtime_error("WebP encoding failed");
  FILE *f = fopen(file, "wb");
  if (!f)
    throw std::runtime_error(file);
  size_t count = fwrite(raw, 1, size, f);
  if (fclose(f) || count != size)
    throw std::runtime_error(file);
  fprintf(stderr, "%s %zu KB\n", file, size / 1024);
}
void skyscraper(float x, float y, float w, float depth, C lamps) {
  C fog = mix(c(0x160636), c(0x934fa6), depth);
  C wall = mix(c(0x060d24), c(0x262949), r()) + fog * depth * .7f;
  float seam = x + w * r(.25, .72);
  box(x, y, w, 900 - y, wall);
  box(x, y, seam - x, 900 - y, wall * .66f);
  float z = max(2.f, w / 18);
  for (int j = 0; j < 4; j++) {
    float u = x + r(.03, .83) * w, h = r(.03, .36) * w;
    box(u, y - h, w * .14f, h, wall * .91f);
    if (j == 0) {
      box(u, y - h * 2, 1, h * 2, wall);
      light(u, y - h * 2, 1, pink);
    }
  }
  for (float i = x + z; i < x + w - z; i += z) {
    float p = r(.1, .69);
    for (float j = y + z; j < 885; j += z * 1.72f) {
      if (r() < p)
        box(i, j, z * .64f, z * .61f, (r() < .16f ? gold : lamps) * r(.2, .99), .79f - depth * .52f);
    }
  }
  if (w < 38)
    return;
  int pattern = r(0, 4);
  float edge = r() > .5f ? x : x + w;
  for (float j = y + 13; j < 890; j += r(35, 78)) {
    box(x, j, w, 4, wall * .46f);
    if (pattern == 0) {
      box(x, j, w, 2, lamps);
      shine(x + w * .5f, j, w * .53f, 6, lamps * .47f);
    }
  }
  if (pattern == 1 || pattern == 2) {
    box(edge - 2, y, 4, 900 - y, lamps);
    shine(edge, (900 + y) / 2, 9, 420, lamps * .41f);
    for (int k = 0; k < 3; k++)
      box(seam + 4 * k, y, 2, 900 - y, lamps, .55);
  }
  if (pattern == 3) {
    float py = y + w * .27f;
    box(x, py, w, w * .31f, lamps, .65f);
    for (int i = 0; i < 6; i++)
      box(x, py + i * w * .052f, w, 2, wall);
    shine(x + w * .5f, py, w, w * .44f, lamps * .43f);
  }
}
void neon() {
  sky(654, 0x070924, 0x5263e1, 0x381856, 942, 654, 0, c(0xef4389), .9);
  shine(1294, 557, 450, 189, C(0, 98, 134));
  for (int k = 0; k < 3; k++) {
    for (float x = -10; x < W;) {
      float w = r(17, 41) * (k + 1), y = r(270, 602) + 120 * k - 153 * sq((x - 966) / 900);
      C col = r() < .43 ? pink : aqua;
      skyscraper(x, y, w, .91f - k * .35f, col);
      x += w * r(.78, 1.04);
    }
    shine(1026, 573 + k * 120, 1080, 142, k == 1 ? C(66, 12, 34) : C(12, 35, 58));
  }
  skyscraper(790, 395, 103, .16, aqua);
  skyscraper(1230, 436, 96, .2, pink);
  skyscraper(1711, 225, 145, .07, aqua);
  skyscraper(29, 117, 140, .03, pink);
  // Observation spire with three floating rings.
  float x = 1056;
  C metal = c(0x14123c);
  shine(x, 433, 158, 230, C(47, 5, 71));
  taper(x, 206, 2, x, 878, 74, metal);
  for (int i = -8; i <= 8; i++) {
    C lamp = i % 3 == 0 ? pink : aqua;
    line(x + i * 1.9f, 378, x + i * 8.4f, 878, i % 3 == 0 ? 3 : 1, lamp, .8f);
  }
  for (int i = 0; i < 3; i++) {
    float y = 368 + i * 37, w = 52 + i * 25;
    oval(x, y, w, 16, aqua);
    oval(x, y - 4, w, 16, metal);
    oval(x, y - 7, w - 4, 11, pink);
    oval(x, y - 9, w - 7, 10, metal);
    for (float k = -w * .84f; k < w * .85; k += 6)
      box(x + k, y + 7 - sq(k / w) * 6, 3, 2, c(0xffcdff));
    shine(x, y, w * 1.21f, 24, i == 1 ? pink * .61f : aqua * .41f);
  }
  line(x, 344, x, 211, 2, pink);
  light(x, 210, 3, pink);
  for (int i = 0; i < 4; i++)
    skyscraper(906 + 84 * i, r(655, 745), r(65, 109), 0, i % 2 ? aqua : pink);
  // Curving elevated tracks with long exposures of passing traffic.
  for (int k = 0; k < 2; k++) {
    for (int i = 0; i < W; i++) {
      float q = i - 956, y = 761 + 79 * k - .00024f * q * q + q * (k ? -.115f : .095f);
      float z = 1 + sq(q / 550);
      if (i % 85 == 0)
        box(i, y + 4, 7 * z, 295, metal);
      box(i, y, 1, z * 9, c(0x0d0e27));
      box(i, y + z * 7, 1, z, k ? pink : aqua);
      for (int n = 0; n < 3; n++) {
        float a = .39f + .61f * ease(-.22f, .14f, noise(i * .012f, k * 9 + n));
        box(i, y - (n + 1) * 2 * z, 1, 1.5f * z, n % 2 ? aqua : pink, a);
      }
      if (i % 11 == 0)
        shine(i, y, 11, 12 * z, (k ? pink : aqua) * .26f);
    }
  }
  for (int k = 0; k < 1500; k++) {
    float x = r(0, W), y = r(0, 930), h = r(7, 42);
    line(x, y, x - h * .24f, y + h, .83f, c(0xb4c4ff), r(.025, .12));
  }
  for (int k = 0; k < 4; k++) {
    float x = 118 + k * 570;
    box(x, 792, 17, 130, metal);
    box(x, 792, 5, 109, k % 2 ? aqua : pink);
  }
  box(0, 797, W, 8, metal);
  box(0, 794, W, 2, aqua);
  box(0, 863, W, 5, metal);
  box(0, 870, W, 2, pink);
  pavement(892, c(0x07081f), c(0x1d1142), true);
  for (int i = 0; i < W; i += 160) {
    C col = i < 960 ? pink : aqua;
    box(i + 7, 895, 144, 4, col);
    shine(i + 79, 896, 71, 12, col * .51f);
  }
  for (int i = 0; i < 550; i++) {
    float x = r(0, W), y = r(903, H), z = r(.4, 4);
    oval(x, y, z * 3, z * .41f, r() < .5f ? aqua : pink, r(.07, .44));
  }
  finish("neon.webp");
}

void mosque(float x, float y, float z) {
  C dark = c(0x34203a), sunlit = c(0xb25649);
  auto dome = [&](float a, float b, float w) {
    float u = x + a * z, v = y + b * z, t = w * z;
    box(u - t, v, 2 * t, y - v, dark);
    for (int i = 0; i < t * .77f; i++) {
      float f = sqrtf(1 - sq(i / (t * .77f))) * t;
      row(u - f, u + f, v - i, dark);
      row(u - f, u - f * .56f, v - i, sunlit, .57f);
      row(u - f, u - f * .91f, v - i, gold, .68f);
    }
    line(u, v - t * .74f, u, v - t * 1.07f, 2 * z, dark);
    oval(u, v - t * 1.05f, 2 * z, 2 * z, gold);
    for (float j = -.83f * t; j < .88f * t; j += 7 * z) {
      box(u + j, v + 3 * z, 2.9f * z, 7 * z, c(0xffd078), r(.4, 1));
    }
    box(u - t - 3 * z, v, 2 * t + 6 * z, 2 * z, dark);
  };
  dome(0, -62, 57);
  for (int i : {-1, 1}) {
    dome(i * 53, -36, 31);
    dome(i * 90, -14, 21);
  }
  dome(0, -28, 39);
  for (int i : {-1, 1})
    for (int j = 0; j < 2; j++) {
      float u = x + i * (75 + j * 40) * z, v = y - (153 - j * 36) * z;
      taper(u, v, 3 * z, u, y, 6 * z, dark);
      taper(u, v - 35 * z, 0, u, v, 3.5f * z, dark);
      box(u - 3 * z, v, z, y - v, sunlit);
      for (int k = 0; k < 3; k++) {
        float t = v + (19 + k * 23) * z;
        taper(u, t, 7 * z, u, t + 6 * z, 4 * z, dark);
        box(u - 7 * z, t, 14 * z, z, gold);
      }
    }
}
void istanbul() {
  sky(258, 0x101e4b, 0xf47848, 0x8f455d, 854, 548, 67, c(0xffdb77), 1.05);
  hill(565, 165, -.05, c(0xa85261), c(0xf59760));
  hill(610, 94, .02, c(0x74405a), c(0xd57859));
  for (int k = 0; k < 3; k++) {
    float shore = 638 + k * 37;
    C dark = mix(c(0x633557), c(0x241c38), k * .5f);
    for (float u = -14; u < W; u += r(6, 15)) {
      float v = shore + fb(u * .005f, shore) * 70 - 76 * sq((u - 1089) / 990) - r(1, 21);
      float w = r(8, 31);
      C wall = dark * r(.8, 1.24);
      box(u, v, w, 736 - v, wall);
      taper(u + w * .5f, v - 6, 0, u + w * .5f, v, w * .57f, wall * .8f);
      for (float x = u + 2; x < u + w - 2; x += 5)
        for (float y = v + 3; y < v + 20; y += 6)
          if (r() < .6)
            box(x, y, 2.6, 2.8, gold, r(.39, 1));
    }
    if (k == 1) {
      mosque(1009, 670, 1.18);
      mosque(450, 638, .68);
    }
  }
  C dark = c(0x201e3b);
  // Suspension bridge receding toward the opposite shore.
  auto road = [](float x) { return 634 - .062f * (x - 1100); };
  for (int i = 1095; i < W; i++) {
    float z = .63f + (i - 1095) * .0012f, y = road(i);
    float arc = i < 1220   ? sq((i - 1010) / 210.f)
                : i < 1670 ? sq((i - 1445) / 225.f)
                           : sq((i - 1870) / 200.f);
    float cable = y - z * (19 + 122 * arc);
    if (i % 11 == 0)
      box(i, cable, 1, y - cable, dark, .93f);
    box(i, cable, 1, z * 3, dark);
    box(i, y, 1, z * 8, dark);
    if (i % 8 == 0) {
      light(i, cable, z * .81f, c(0xff9a34));
      light(i, y, z, gold);
    }
  }
  for (int i : {1220, 1670}) {
    float z = .63f + (i - 1095) * .0012f, y = road(i) - 153 * z;
    for (int side : {-1, 1}) {
      float u = i + side * 13 * z;
      box(u - 4 * z, y, 8 * z, 734 - y, dark);
      box(u - 5 * z, y, 2 * z, 724 - y, gold, .63f);
      light(u, y, 1.6f * z, pink);
    }
    for (float v : {y + 9 * z, road(i) + 10 * z})
      box(i - z * 14, v, z * 28, 7 * z, dark);
  }
  for (int i = 0; i < 280; i++)
    light(r(0, W), r(709, 731), r(.46, 1.5), gold);
  shine(833, 625, 342, 183, C(80, 27, 3));
  water(735, c(0x1b3461), .77);
  shine(835, 788, 120, 90, C(126, 57, 7));
  for (int i = 0; i < 280; i++) {
    float x = 861 + r(-1, 1) * r(11, 215), y = r(736, 910);
    oval(x, y, r(2, 18), r(.35, 1.35), c(0xffda74), r(.34, .92));
  }
  // Two-deck ferry and wake.
  for (int i = 0; i < 290; i++)
    oval(r(729, 1040), r(821, 838), r(2, 28), r(.4, 1.2), c(0xfcc9a8), r(.13, .5));
  taper(987, 805, 108, 980, 825, 85, dark);
  for (int y : {780, 793}) {
    box(914, y, 138, 12, c(0xffd49d));
    box(909, y - 2, 148, 3, dark);
    for (int j = 0; j < 16; j++)
      box(919 + j * 8, y + 2, 6, 6, dark);
  }
  box(965, 760, 15, 19, gold);
  box(965, 756, 15, 6, dark);
  box(1028, 747, 2, 31, dark);
  line(894, 802, 1029, 751, 1, dark, .78);
  light(1029, 747, 1.8, gold);
  for (int i = 0; i < 13; i++) {
    float x = r(749, 1090), y = r(320, 463), w = r(4, 15);
    for (int side : {-1, 1}) {
      line(x, y, x + side * w * .53f, y - w * .35f, 1.9, dark);
      line(x + side * w * .53f, y - w * .35f, x + side * w, y - w * .27f, 1.4, dark);
    }
  }
  pavement(917, c(0x17162e), c(0x965544));
  for (int i = -48; i < W + 72; i += 245) {
    box(i - 12, 828, 24, 101, dark);
    oval(i, 828, 18, 9, dark);
    box(i - 12, 841, 4, 79, c(0xe98047));
    box(i - 18, 915, 36, 9, dark);
    for (int k = 0; k < 245; k++)
      box(i + k, 848 + 44 * (1 - sq((k - 122.5f) / 122.5f)), 1, 5, dark);
  }
  for (int x : {112, 1804}) {
    box(x - 8, 515, 16, 419, dark);
    box(x - 17, 844, 34, 96, dark);
    box(x - 27, 922, 54, 19, dark);
    taper(x, 425, 4, x, 463, 55, dark);
    taper(x, 463, 42, x, 558, 29, dark);
    taper(x, 468, 35, x, 548, 24, c(0xffb238));
    box(x - 3, 463, 6, 90, dark);
    shine(x, 509, 92, 108, C(124, 52, 1));
    light(x, 507, 17, gold);
  }
  finish("istanbul.webp");
}
// Leaf clusters have small, individually lit petals on the side facing the sky.
void leaves(float x, float y, float w, C shadow, C sun, int count = 115) {
  oval(x, y, w * .78f, w * .4f, shadow);
  for (int i = 0; i < count; i++) {
    float a = r(0, 6.2832), b = sqrtf(r()), u = cosf(a) * b, v = sinf(a) * b;
    float size = w * r(.04, .16);
    float bright = sat(.35f - .65f * v - .18f * u + r(-.3, .19));
    C col = mix(shadow, sun, bright);
    oval(x + u * w, y + v * w * .58f, size, size * r(.42, .95), col);
    if (i % 2 == 0)
      oval(x + u * w + size, y + v * w * .58f, size * .47f, size * .38f, col + 32.f);
  }
}
void branch(float x, float y, float angle, float h, float w, C shadow, C sun, int n) {
  float u = x + cosf(angle) * h, v = y + sinf(angle) * h;
  C bark = c(0x21162f);
  int steps = int(h * .41f) + 1;
  for (int i = 0; i <= steps; i++) {
    float t = float(i) / steps, z = w * (1 - .4f * t);
    float a = mix(x, u, t), b = mix(y, v, t) + sinf(t * 3.14f) * w * .42f;
    oval(a, b, z, z, bark);
    oval(a + z * .72f, b, z * .21f, z * .58f, shadow, .24f);
  }
  if (n == 0) {
    float size = h * r(.69, 1.14);
    leaves(u, v, size, shadow, sun);
    return;
  }
  for (int i = -1; i <= 1; i++)
    branch(u, v, angle + r(-.26, .26) + i * .63f, h * r(.55, .79), w * r(.45, .67), shadow, sun, n - 1);
}
void meadow(float y, float slope, C shade, C grass, C rim, C petals) {
  auto start = [&](float x) {
    return y + slope * (x - 960) - 69 * sq((x - 1080) / 1000) + fb(x * .011f, y) * 25;
  };
  for (int x = 0; x < W; x++) {
    float t = start(x);
    for (int j = max(0, int(t)); j < H; j++) {
      float z = (j - t) / 160;
      float a = fb(x * .029f, j * .059f);
      C col = mix(shade, grass, sat(1 - z + a));
      pix(x, j) = col + rim * bell(z * 8) * .47f;
    }
  }
  for (int j = 795; j < H + 70; j++)
    for (int i = 0; i < 103; i++) {
      float x = r(0, W), d = j - start(x);
      if (d < 0)
        continue;
      float factor = 1 + 1.6f * sq((x - 1150) / 980);
      float h = r(3, 17) * factor;
      float wind = sin(x * .01) + noise(x * .009, j * .041);
      float u = x + h * (.24f + .32f * wind);
      float light = sat(.7f - d / 185 + noise(x * .025f, j * .021f) + r(-.39, .37));
      C col = mix(shade, grass, light) + rim * (bell(d / 58) * r(.02, .42));
      line(x, j, u, j - h, r(1, 3), col);
      if (r() < .026) {
        float z = r(1.8, 4) * factor;
        line(x, j, u, j - h * 1.83f, 1.6f, grass * .74f);
        for (int n = 0; n < 5; n++)
          oval(u + z * cosf(n * 1.26f), j - h * 1.83f + z * sinf(n * 1.26f) * .67f, z * .71f, z * .58f,
               petals * r(.69, 1.24));
        oval(u, j - h * 1.83f, z * .54f, z * .42f, gold);
      }
    }
}
void lantern(float x, float y, float z) {
  C frame = c(0x2c1729);
  oval(x, y, 22 * z, 31 * z, c(0xff3e21));
  for (int j = -4; j <= 4; j++)
    box(x - z * sqrtf(475 - 19 * j * j), y + j * 6 * z, z * sqrtf(475 - 19 * j * j) * 2, z, frame, .48);
  box(x - 10 * z, y + 29 * z, 20 * z, 6 * z, frame);
  box(x - 10 * z, y - 35 * z, 20 * z, 6 * z, frame);
  shine(x, y, 62 * z, 64 * z, C(125, 39, 3));
  shine(x, y, 13 * z, 27 * z, C(255, 146, 64));
}
void kyoto() {
  sky(37, 0x151345, 0xf2969f, 0x64346f, 1047, 535, 82, c(0xffdfb9), .57);
  stars(650);
  mountain(988, 419, .43, c(0xa86091), c(0xf8c0c0), c(0xf4afa9));
  hill(616, 158, -.08, c(0x754078), c(0xef91a5), 41);
  hill(665, 108, .035, c(0x3a2757), c(0xe77e99), 25);
  // Eaves sweep upward at both corners.
  C dark = c(0x261733);
  for (int k = 0; k < 5; k++) {
    float x = 773, y = 713 - k * 47, w = 111 - k * 11;
    box(x - w * .53f, y - 30, w * 1.06f, 52, dark);
    for (float u = -w * .43f; u < w * .47f; u += 10)
      box(x + u, y - 11, 7, 15, c(0xffae53), r(.48, .99));
    for (int i = -w; i <= w; i++) {
      float d = abs(i / w);
      float u = y - 18 - 31 * sq(d);
      box(x + i, u - 32 * sq(1 - d), 1, 11 + 32 * sq(1 - d), dark);
      box(x + i, u, 1, 2, c(0xfc8a79));
    }
    if (k == 4) {
      box(x - 2, y - 118, 4, 78, dark);
      for (int j = 0; j < 7; j++)
        oval(x, y - 67 - j * 5, 10 - j, 2, dark);
    }
  }
  shine(804, 610, 224, 160, C(89, 22, 23));
  hill(738, 91, 0, c(0x33204a), c(0x714974), 18);
  for (int side : {-1, 1}) {
    for (int i = 0; i < 4; i++) {
      float x = 1060 + side * (237 + i * 155);
      branch(x, 760, -1.55f + r(-.32, .32), r(79, 132), r(9, 17), c(0x792657), c(0xff99bc), 3);
    }
  }
  for (int i = 0; i < 125; i++)
    leaves(r(0, W), r(742, 770), r(25, 70), c(0x16363f), c(0x738b62), 58);
  water(772, c(0x192e58), .81);
  // Vermilion torii with a ceremonial rope, bells and folded paper.
  float x = 1061;
  C scarlet = c(0xe23720), wine = c(0x7b1929);
  for (int side : {-1, 1}) {
    float a = x + side * 141, b = x + side * 162;
    for (int i = -19; i <= 19; i++) {
      float u = i / 19.f;
      C col =
          mix(wine, scarlet, sat(.89f - .72f * u - u * u * .45f)) + C(66, 80, 21) * bell((u + .69f) / .12f);
      line(a + i, 415, b + i * 1.17f, 802, 1.8f, col);
    }
    box(a - 24, 410, 48, 15, dark);
    box(b - 28, 754, 56, 58, dark);
    box(b - 35, 802, 70, 13, dark);
    box(b - 31, 752, 62, 4, gold);
    oval(b, 816, 42, 4, c(0xff9b85), .33f);
    for (int i = 0; i < 60; i++)
      oval(b + r(-23, 23), r(818, 902), r(2, 23), r(.6, 2), scarlet, .39f);
  }
  for (int i = -231; i <= 231; i++) {
    float t = i / 231.f, u = 394 - 36 * sq(t * t);
    box(x + i, u, 1, 21, dark);
    box(x + i, u, 1, 3, gold);
    if (abs(i) < 212) {
      box(x + i, u + 21, 1, 19, wine);
      box(x + i, u + 24, 1, 11, scarlet);
    }
  }
  box(x - 184, 479, 368, 25, wine);
  box(x - 184, 479, 368, 16, scarlet);
  box(x - 184, 479, 368, 3, gold);
  box(x - 26, 408, 52, 81, scarlet);
  box(x - 21, 417, 42, 64, dark);
  for (int i = -145; i <= 145; i++) {
    float u = 510 + 42 * (1 - sq(i / 145.f));
    box(x + i, u, 1, 6, i % 6 < 2 ? c(0xa96735) : gold);
    if (i % 41 == 0) {
      for (int j = 0; j < 4; j++)
        line(x + i + 4 * (j % 2), u + 7 * j, x + i + 4 * (1 - j % 2), u + 7 * j + 7, 5, c(0xffeed2));
    }
  }
  for (int side : {-1, 1}) {
    float u = x + side * 123;
    line(u, 502, u, 583, 2, dark);
    lantern(u, 608, .77f);
  }
  for (int i = 0; i < 5; i++) {
    float u = 127 + i * 131;
    line(u, 0, u, 386 - i * 39, 2, dark);
    lantern(u, 419 - i * 39, 1.12f - i * .09f);
  }
  pavement(907, c(0x181226), c(0x916274));
  for (int side : {-1, 1}) {
    branch(x + side * 944, 955, -1.57f - side * .44f, 329, 53, c(0x641549), c(0xff78ac), 5);
  }
  for (int side : {-1, 1})
    for (int i = 0; i < 85; i++) {
      float u = x + side * r(449, 1050);
      leaves(u, 913 + .00017f * sq(u - x) + r(-49, 68), r(32, 83), c(0x102a31), c(0x57845a), 67);
    }
  for (int i = 0; i < 1600; i++) {
    float u = r(0, W), v = r(777, H);
    oval(u, v, r(1.3, 6), r(.5, 2.2), c(0xff99c9), r(.31, .94));
  }
  finish("kyoto.webp");
}
// The arch is cut from individual courses of masonry, with a deep shaded return.
void viaduct(float x, float y, float width, int count, C shadow, C face, C trim) {
  for (int k = 0; k < count; k++) {
    float u = x + (k + .5f) * width;
    for (int i = 0; i < width; i++) {
      float a = i - width * .5f;
      float b = a / (width * .42f);
      float h = abs(b) >= 1 ? 450 : width * (.61f - .44f * sqrtf(1 - b * b));
      float depth = h;
      if (abs(b - .04f) < 1)
        depth = width * (.7f - .44f * sqrtf(1 - sq(b - .04f)));
      if (abs(b) < 1 && b < -.96f)
        depth = 450;
      if (depth > h)
        box(u + a, y + h, 1, depth - h, shadow);
      for (int j = 0; j < h && j + y < H; j++) {
        int row = j / 9;
        float mortar = hash(int((i + (row % 2) * 12) / 24), row);
        float lit = .14f + .6f * ease(-.18f, -.43f, b) + .13f * ease(.86f, 1.f, b);
        float rim = sqrtf(sq(b) + sq((j / width - .61f) / .44f));
        C color = mix(shadow, face, sat(lit + .27f * mortar));
        if (j < .61f * width && rim > 1 && rim < 1.14f)
          color = mix(face, trim, .25f + .45f * hash(int(atan2f(.61f * width - j, a) * 20), k));
        if (j % 9 == 0)
          color *= .91f;
        pix(int(u + a), int(y + j)) = color;
      }
    }
    for (int j = 0; j < 6; j++)
      box(u - width * .5f + j * width / 6, y - 14, 2, 17, shadow);
  }
  box(x, y, width * count, 8, shadow);
  box(x, y, width * count, 2, trim);
  box(x, y - 14, width * count, 3, shadow);
  box(x, y - 15, width * count, 1, trim);
}
void turret(float x, float y, float w, float h, bool flag) {
  C stone = c(0x383568), slate = c(0x141337);
  for (int i = -w; i <= w; i++) {
    float t = i / w;
    C col = mix(stone, c(0xffc27f), .6f * ease(.16f, -1.f, t));
    col += C(32, 32, 48) * bell((t + .39f) / .3f);
    col *= .76f + ease(-.2f, -.3f, t) * .25f;
    for (int j = 0; j < h; j += 7)
      box(x + i, y + j, 1, 7, col * (1 + hash((i + (j % 2) * 8) / 15, j) * .12f));
  }
  for (int j = 0; j < h - 30; j += 46) {
    for (int i = -1; i <= 1; i++) {
      float a = x + i * w * .63f, b = y + j + 12;
      float z = w * .12f;
      box(a - z, b, 2 * z, z * 4, slate);
      taper(a, b - 2 * z, 0, a, b, z, slate);
      if (r() < .74f) {
        box(a - z * .73f, b, z * 1.46f, z * 3.63f, c(0xffc363));
        taper(a, b - z * 1.57f, 0, a, b, z * .73f, c(0xffc363));
        shine(a, b + 3 * z, z * 3, z * 5, C(95, 33, 0));
      }
    }
    box(x - w - 2, y + j + 3, w * 2 + 4, 3, slate);
    box(x - w - 2, y + j + 1, w * 2 + 4, 2, stone + 33.f);
  }
  float top = y - 3.26f * w;
  for (int j = 0; j < y - top; j++) {
    float t = j / (y - top), a = (.46f * t + .79f * sq(t)) * w;
    row(x - a, x + a, top + j, slate);
    row(x - a, x - .3f * a, top + j, c(0x465092));
    row(x - a, x - .84f * a, top + j, c(0xe0b3bd));
    if (j % 9 == 0)
      row(x - a, x + a, top + j, c(0xffa54b), .32f);
  }
  box(x - w * 1.24f, y - 3, w * 2.48f, 3, gold);
  box(x - 1, top - 21, 2, 22, c(0x302348));
  if (flag) {
    for (int i = 0; i < 41; i++)
      box(x + i, top - 20 + sinf(i * .146f) * 3, 1, 14 - i * .26f, c(0xce1646));
    light(x, top - 22, 1.6, gold);
  }
}
void castle() {
  sky(72, 0x090c35, 0x9755ac, 0x452973, 951, 428, 113, c(0xffecd9), .8);
  stars(1700);
  mountain(496, 383, .37, c(0x39366f), c(0xaba6f6), c(0xb193db));
  mountain(1531, 442, .56, c(0x423874), c(0xf9b5d0), c(0xa683d5));
  hill(655, 258, -.03, c(0x4b3b87), c(0xcd91d2), 32);
  hill(779, 237, .06, c(0x202b5c), c(0x926eb9), 59);
  viaduct(1167, 702, 111, 6, c(0x1a173f), c(0x524375), c(0xf59860));
  for (int i = 0; i < 7; i++)
    light(1167 + 111 * i, 685, 2, gold);
  for (int i = 0; i < 14; i++) {
    float x = r(923, 1233), y = r(449, 565);
    turret(x, y, r(12, 26), 676 - y, i % 5 == 0);
  }
  turret(1071, 391, 43, 267, true);
  turret(1014, 431, 26, 226, false);
  turret(1126, 446, 23, 209, false);
  turret(958, 528, 33, 171, true);
  turret(1213, 510, 29, 176, true);
  // Rose window and stepped central gable.
  C slate = c(0x211b48);
  box(973, 557, 213, 114, c(0x4e4276));
  taper(1081, 457, 0, 1081, 563, 92, slate);
  taper(1081, 492, 0, 1081, 575, 76, c(0x76639a));
  oval(1081, 559, 28, 28, slate);
  oval(1081, 559, 23, 23, gold);
  for (int j = 0; j < 12; j++) {
    float t = j * .523599f;
    line(1081, 559, 1081 + cosf(t) * 23, 559 + sinf(t) * 23, 3, slate);
  }
  oval(1081, 559, 8, 8, c(0xffebb2));
  shine(1081, 559, 39, 39, C(99, 41, 4));
  for (int i = 0; i < 17; i++) {
    float x = 927 + i * 19;
    box(x, 624, 19, 60, slate);
    box(x, 614, 11, 11, slate);
    box(x, 630, 19, 2, gold);
    if (i % 3 == 0)
      light(x, 641, 2, gold);
  }
  for (int x : {922, 1012, 1157, 1249})
    turret(x, x == 922 || x == 1249 ? 591 : 563, 23, 109, false);
  taper(1081, 599, 0, 1081, 631, 22, slate);
  box(1059, 631, 44, 49, slate);
  taper(1081, 605, 0, 1081, 631, 17, gold);
  box(1064, 631, 34, 49, gold);
  shine(1081, 642, 31, 62, C(88, 45, 1));
  for (int i = 0; i < W; i++) {
    float x = i - 1080;
    float top = 675 + max(0.f, abs(x) - 171) * 1.25f + fb(x * .027f, 5) * 42;
    for (int j = top; j < H; j++) {
      float f = fb(i * .025f, j * .007f) + fb(i * .073f, j * .018f) * .42f;
      float t = j - top;
      C col = mix(c(0x131934), c(0x765189), sat(.29f + f - .31f * x / 240));
      if (t < 11 + 24 * f)
        col = mix(c(0x213349), c(0x618476), sat(f + .48f));
      pix(i, j) = mix(col, c(0xab73b6), .84f * ease(775, 983, j));
    }
    if (r() < .27f && abs(x) > 133 && i < 1690)
      pine(i, top + 16, r(24, 92), c(0x18203e));
  }
  for (int k = 0; k < 2; k++) {
    for (int j = 0; j < 287; j++) {
      float u = 1120 + sin(j * .008f) * 12 + fb(j * .035f, 97) * 6 + 32 * k;
      float z = 12 + k * 6 + j * .042f;
      for (int i = 0; i < z; i++) {
        C color = mix(c(0x478dd8), c(0xcdfeff), sat(.59f + noise(i, j * .019f)));
        row(u + i, u + i + 1, j + 676, color,
            (.84f - .84f * sq(j / 287.f)) * ease(-.08f, .28f, (i + .5f) / z + noise(i, j * .03f) * .32f));
      }
    }
  }
  shine(1028, 886, 882, 106, C(22, 29, 69));
  for (int i = 0; i < 220; i++) {
    float x = r(0, W);
    if (x < 714 || x > 1508)
      pine(x, 950, r(56, 505) * abs(x - 1074) / 960, c(0x0f1631) * r(.8, 1.36));
  }
  meadow(917, .03, c(0x0d152f), c(0x237279), c(0x9fd6ff), c(0xd390ff));
  for (int i = 0; i < 120; i++)
    light(r(0, W), r(810, 1065), r(.5, 2), c(0xaaffac));
  finish("castle.webp");
}
void train() {
  C iron = c(0x181929), red = c(0xb9251c), brass = c(0xf29440);
  auto wheel = [&](float x, float radius) {
    float y = 634 - radius;
    oval(x, y, radius, radius, iron);
    oval(x, y, radius - 3, radius - 3, brass);
    oval(x, y, radius - 5, radius - 5, red);
    for (int k = 0; k < 10; k++) {
      float t = k * .6283f;
      line(x, y, x + (radius - 5) * cosf(t), y + (radius - 5) * sinf(t), 2.5f, iron);
    }
    oval(x, y, 4, 4, c(0xffbf66));
  };
  for (int k = 0; k < 4; k++) {
    int x = 571 - k * 252;
    box(x, 605, 260, 8, iron);
    for (int a : {20, 49, 190, 219})
      wheel(x + a, 13);
    box(x, 535, 239, 75, red);
    box(x, 535, 239, 48, c(0xe58944));
    for (int i = 0; i < 10; i++) {
      int u = x + 9 + i * 23;
      box(u, 547, 18, 29, iron);
      box(u + 2, 549, 14, 24, c(0xffd06e));
      box(u + 8, 549, 2, 24, red);
      box(u, 555, 18, 2, red);
      shine(u + 9, 561, 14, 23, C(66, 30, 0));
    }
    box(x, 604, 239, 6, iron);
    box(x, 584, 239, 3, brass);
    box(x - 2, 529, 243, 13, iron);
    box(x + 1, 527, 237, 4, c(0x775448));
  }
  box(824, 563, 97, 47, red);
  box(824, 562, 97, 6, iron);
  for (int i = 0; i < 56; i++)
    oval(r(830, 916), r(554, 565), r(3, 8), r(2, 6), iron * r(.88, 1.26));
  wheel(845, 13);
  wheel(896, 13);
  box(924, 517, 87, 91, red);
  box(920, 510, 96, 14, iron);
  box(918, 510, 100, 3, brass);
  for (int x : {937, 969}) {
    box(x, 531, 27, 38, iron);
    box(x + 3, 534, 21, 32, c(0xffbe54));
    box(x + 12, 532, 3, 37, iron);
  }
  for (int y = 537; y < 596; y++) {
    float f = bell((y - 550) / 8.f);
    box(1006, y, 159, 1, iron + C(73, 68, 74) * f);
  }
  for (int i = 0; i < 4; i++)
    box(1024 + i * 43, 537, 5, 59, brass);
  for (int x : {1035, 1079}) {
    oval(x, 522, 13, 12, brass);
    box(x - 13, 522, 26, 15, red);
  }
  taper(1137, 487, 21, 1137, 513, 12, iron);
  box(1125, 508, 24, 30, iron);
  box(1113, 482, 48, 8, iron);
  box(1117, 490, 40, 4, brass);
  oval(1166, 567, 11, 30, iron);
  box(925, 593, 268, 14, red);
  box(926, 590, 265, 4, brass);
  taper(1172, 606, 13, 1190, 629, 17, red);
  for (int i : {960, 1014, 1068})
    wheel(i, 25);
  for (int i : {1117, 1154})
    wheel(i, 14);
  line(960, 610, 1070, 610, 6, c(0xd09774));
  line(1068, 610, 1113, 592, 6, c(0xd09774));
  box(1162, 530, 15, 22, iron);
  for (int i = 0; i < 203; i++)
    box(1179 + i, 542 - i * .205f, 1, 2 + i * .41f, c(0xffc463), .44f * sq(1 - i / 203.f));
  light(1177, 542, 7, gold);
  // Above the chimney the steam expands, then curls back over the carriages.
  for (int i = 0; i < 127; i++) {
    float t = 1 - i / 127.f;
    float x = 1138 - 630 * sq(t), y = 478 - 193 * t + 15 * sin(21 * t) * t;
    float w = (12 + t * 74) * r(.5, 1.25);
    x += r(-.57, .52) * w;
    y += r(-.49, .55) * w;
    float a = .87f - .81f * t;
    for (int j = -w; j < w; j++) {
      float u = w * sqrtf(1 - sq(j / w));
      row(x - u, x + u, int(y + j), mix(c(0xfff3cf), c(0x897585), ease(-.77f, .98f, j / w)), a * .64f);
    }
  }
}
void railway() {
  sky(42, 0x0b3555, 0xfad69b, 0x697083, 695, 433, 42, c(0xffdd99), .68);
  mountain(554, 273, .37, c(0x394973), c(0xffe4bc), c(0xf3b998));
  mountain(1143, 250, .55, c(0x465179), c(0xffebca), c(0xfdc592));
  mountain(1581, 370, .74, c(0x555172), c(0xfbe1bc), c(0xf5c783));
  hill(516, 128, .046, c(0x63506a), c(0xe59873), 48);
  hill(587, 161, -.09, c(0x613953), c(0xfbae6c), 42);
  hill(739, 92, .06, c(0x523142), c(0xf78436), 40);
  shine(728, 571, 674, 122, C(78, 48, 12));
  for (int j = 0; j < 3; j++)
    for (int i = 0; i < 330; i++) {
      float x = r(0, W), y = 735 + 50 * j + fb(x * .004f, 44) * 155;
      if (i % 5 == 0)
        pine(x, y, r(39, 90), c(0x39333a));
      else
        leaves(x, y, r(11, 33), c(0x81332b), c(0xffae31), 42);
    }
  viaduct(0, 636, 188, 10, c(0x261e31), c(0xc7774e), c(0xebba85));
  train();
  for (int side : {-1, 1}) {
    for (int i = 0; i < 174; i++) {
      float x = 960 + side * r(365, 1020);
      float y = 900 - 314 * sq((x - 960) / 935) + r(-33, 110);
      if (i % 4 == 0)
        pine(x, y, r(79, 245), c(0x202835));
      else
        leaves(x, y, r(26, 80), c(0x6c1c29), i % 2 ? c(0xff6021) : c(0xffbf31));
    }
    branch(960 + side * 952, 953, -1.57f - side * .064f, 301, 41, c(0x821f25), c(0xff9d0c), 5);
  }
  meadow(933, -.018, c(0x241623), c(0xb04d18), c(0xffc039), c(0xffb72e));
  for (int i = 0; i < 340; i++) {
    float x = r(0, W), y = r(905, H);
    oval(x, y, r(4, 12), r(2, 5), i % 3 ? gold : c(0xec4321), r(.36, .96));
  }
  finish("railway.webp");
}
int main(int argc, char **argv) {
  if (argc == 1 || !strcmp(argv[1], "neon"))
    neon();
  if (argc == 1 || !strcmp(argv[1], "istanbul"))
    istanbul();
  if (argc == 1 || !strcmp(argv[1], "kyoto"))
    kyoto();
  if (argc == 1 || !strcmp(argv[1], "castle"))
    castle();
  if (argc == 1 || !strcmp(argv[1], "railway"))
    railway();
}
