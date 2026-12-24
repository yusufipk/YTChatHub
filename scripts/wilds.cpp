// Regenerate from the repository root with GLM, libwebp and optional OpenMP.
// nice -n 10 ionice -c 3 c++ -std=c++17 -O3 -fopenmp scripts/wilds.cpp -lwebp -o "$TMPDIR/wilds"
// (cd client/public/voyage && nice -n 10 ionice -c 3 "$TMPDIR/wilds")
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
using std::abs;
using std::max;
using std::min;
constexpr int W = 1920, H = 1080;
C rgb(unsigned v) { return C(v >> 16, v >> 8 & 255, v & 255); }
float sat(float x) { return glm::clamp(x, 0.f, 1.f); }
float step(float a, float b, float x) {
  float t = sat((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}
float sq(float t) { return t * t; }
float bell(float x) { return expf(-x * x); }
float hash(int x, int y) {
  unsigned v = unsigned(x) * 0xc91c635fu + unsigned(y) * 0x7d8b894bu;
  v = (v ^ (v >> 16)) * 0x7feb352du;
  v = (v ^ (v >> 15)) * 0x846ca68bu;
  return ((v ^ (v >> 16)) & 65535) / 65536.f - .5f;
}
float noise(float x, float y) {
  int i = floorf(x), j = floorf(y);
  float u = step(0, 1, x - i), v = step(0, 1, y - j);
  return mix(mix(hash(i, j), hash(i + 1, j), u), mix(hash(i, j + 1), hash(i + 1, j + 1), u), v);
}
float fb(float x, float y, int oct = 6) {
  float sum = 0, w = .65f;
  while (oct--) {
    sum += noise(x, y) * w;
    float a = x * 1.75f + y * 1.21f;
    y = y * 1.75f - x * 1.21f;
    x = a;
    w *= .53f;
  }
  return sum;
}

struct Scene {
  std::vector<C> im = std::vector<C>(W * H);
  std::mt19937 engine;
  explicit Scene(unsigned seed) : engine(seed) {}
  float rnd(float lo = 0, float hi = 1) { return mix(lo, hi, float(engine()) / 4294967296.f); }
  C &pixel(int x, int y) { return im[y * W + x]; }
  template <class F> void rect(int x0, int y0, int x1, int y1, F draw) {
    for (int y = max(0, y0); y < min(y1, H); ++y)
      for (int x = max(0, x0); x < min(x1, W); ++x)
        draw(x, y, pixel(x, y));
  }
  void oval(float x, float y, float w, float h, C c, float alpha = 1) {
    for (int j = max(0, int(y - h)); j <= min(H - 1, int(y + h)); j++) {
      float a = w * sqrtf(max(0.f, 1 - sq((j - y) / h)));
      for (int i = max(0, int(x - a)); i <= min(W - 1, int(x + a + 1)); i++)
        pixel(i, j) = mix(pixel(i, j), c, alpha * sat(a + .5f - abs(i - x)));
    }
  }
  void glow(float x, float y, float w, float h, C c) {
    rect(x - 2 * w, y - 2 * h, x + 2 * w, y + 2 * h,
         [&](float i, float j, C &p) { p += c * bell((i - x) / w) * bell((j - y) / h); });
  }
  void line(P a, P b, float width, C c, float end = -1) {
    if (end < 0)
      end = width;
    float r = 1 + max(width, end) * .5f;
    P d = b - a;
    float inv = 1 / max(.0001f, dot(d, d));
    rect(min(a.x, b.x) - r, min(a.y, b.y) - r, max(a.x, b.x) + r + 1, max(a.y, b.y) + r + 1,
         [&](float i, float j, C &p) {
           P v = P(i, j) - a;
           float t = sat(dot(d, v) * inv);
           p = mix(p, c, sat(.5f + .5f * mix(width, end, t) - length(v - t * d)));
         });
  }
  void arc(P a, P b, P c, float w, float e, C col, int n = 12) {
    P prev = a;
    for (int i = 1; i <= n; i++) {
      float t = float(i) / n;
      P p = mix(mix(a, b, t), mix(b, c, t), t);
      line(prev, p, mix(w, e, t - 1.f / n), col, mix(w, e, t));
      prev = p;
    }
  }
  void save(const char *name, float quality) {
    std::vector<uint8_t> buf(W * H * 3);
    rect(0, 0, W, H, [&](int x, int y, C &p) {
      float vignette = sat(sq((x - 1000) / 1240.f) + sq((y - 620) / 784.f));
      C c = p * (1 - .28f * sq(vignette)) + 4.f * hash(x, y);
      for (int i = 0; i < 3; i++)
        buf[(y * W + x) * 3 + i] = glm::clamp(c[i] + .5f, 0.f, 255.f);
    });
    uint8_t *raw = nullptr;
    size_t n = WebPEncodeRGB(buf.data(), W, H, W * 3, quality, &raw);
    std::unique_ptr<uint8_t, decltype(&WebPFree)> data(raw, WebPFree);
    if (!n)
      throw std::runtime_error("WebP encoding failed");
    FILE *out = fopen(name, "wb");
    if (!out)
      throw std::runtime_error(name);
    size_t size = fwrite(raw, 1, n, out);
    if (fclose(out) || size != n)
      throw std::runtime_error(name);
    fprintf(stderr, "%s %zu KB\n", name, n / 1024);
  }

  void sky(P sun, float radius, unsigned zenith, unsigned dusk, unsigned horizon, float cloud) {
    rect(0, 0, W, H, [&](float x, float y, C &p) {
      float d = length(P(x, y) - sun), t = y + 72 * fb(.001f * x, .003f * y) + sq((x - sun.x) / 122);
      float u = fb(x * .0048f, t * .013f), v = fb(x * .003f, u * .82f + t * .011f + 2);
      float rays = fb(atan2f(x - sun.x, sun.y - y) * 18, 21, 4);
      C c = mix(rgb(zenith), rgb(dusk), step(20, 540, t));
      c = mix(c, rgb(horizon), step(340, 690, t));
      float amount = step(.045f, .23f, v) * step(60, 635, t) * cloud;
      c = mix(c, mix(rgb(0x9a5b86), rgb(0xffb267), step(160, 620, t)), amount);
      c += C(71, 72, 37) * amount * step(.11f, .28f, u + v * .55f);
      c +=
          C(106, 99, 48) * bell(d / 455.f) * (.86f + rays * .46f) + C(102, 91, 54) * bell(d / (radius * 1.95f));
      c += C(89, 73, 64) * bell(d / (radius * 1.13f));
      p = mix(c, rgb(0xfffee0), step(radius + 1, radius - 1, d));
    });
  }
  void range(float base, float height, float rough, C shade, C fog, int layer) {
    for (int x = 0; x < W; x++) {
      float top = base - height * (.31f + fb(x * .004f, layer) * rough + sq((x - 982) / 1160.f));
      for (int y = max(0, int(top)); y < min(H, int(base + height)); y++) {
        float v = (y - top) / height;
        float ridge = fb((x + y * .54f) * .024f, y * .01f, 4);
        pixel(x, y) = mix(shade, fog, sat(v * 1.09f + .15f + ridge * .47f));
      }
    }
  }
  void grass(float x, float y, float h, C c, float spread) {
    for (int n = 0; n < 14; n++) {
      float k = rnd(-1, 1), l = h * rnd(.4f, 1.16f);
      P a(x + k * h * .14f, y), b = a + P(k * l * spread, -l * (1 - .54f * abs(k)));
      arc(a, mix(a, b, .46f) - P(0, .17f * l), b, 1 + h * .042f, .3f, c * rnd(.7f, 1.21f), 4);
    }
  }
  void palm(float x, float y, float h, float lean, C shade, C rim) {
    P top(x + lean * h, y - h), root(x, y), bend = top + P(-lean * h, h * .45f);
    arc(root, bend, top, h * .075f, h * .033f, shade);
    P delta(-h * .018f, 0);
    arc(root + delta, bend + delta, top + delta, h * .018f, h * .007f, rim * .78f);
    for (int n = 0; n < 22; n++) {
      float side = (n % 2 == 0 ? -1.f : 1.f), span = rnd(.16f, .62f) * side * h;
      float rise = rnd(-.12f, .49f);
      P end = top + P(span, rise * h), mid = top + P(span * .48f, -h * rnd(.03f, .5f));
      C c = mix(shade, rim, rnd(.05f, .44f));
      arc(top, mid, end, .029f * h, .6f, c);
      for (int i = 0; i < 28; i++) {
        float t = rnd();
        P p = mix(mix(top, mid, t), mix(mid, end, t), t);
        P q = p + P(span * .10f, h * rnd(.04f, .18f)) * (1 - .57f * t);
        line(p, q, h * .026f, c * rnd(.72f, 1.17f), .45f);
      }
      if (rise < .08f)
        arc(top, mid, end, .013f * h, .3f, rim);
    }
  }
  void pyramid(float x, float y, float h, float air) {
    rect(x - h * 1.43f, y - h - 2, x + h * 1.12f, y + 10, [&](float i, float j, C &p) {
      float u = (i - x) / h, v = (j - y + h) / h;
      float edge = max(-u / 1.38f, u / 1.09f);
      if (v < edge || v > 1 - .078f * abs(u + .3f))
        return;
      float layer = (j - y + h - u * 7) * .22f;
      float brick = (i + hash(8, floorf(layer)) * 24) * .10f;
      float stone = hash(floorf(brick), floorf(layer)) * 28 + 21 * fb(i * .034f, j * .057f);
      stone -= step(.77f, 1.f, glm::fract(layer)) * 30 + step(.90f, 1.f, glm::fract(brick)) * 11;
      C light = mix(rgb(0xffee9b), rgb(0xff9d38), v);
      C shade = mix(rgb(0xae5831), rgb(0x743444), v);
      C c = mix(light, shade, step(-.004f, .004f, u + .31f * v));
      if (v < .14f + noise(i * .4f, 9) * .054f)
        c += C(31, 24, 22);
      p = mix(c + stone, rgb(0xffc269), sat(air + .39f * sq(v)));
    });
  }
  void dune(float x, float y, float w, float h, float air, bool front = false) {
    rect(0, y - h - 3, W, H, [&](float i, float j, C &p) {
      float u = (i - x) / w;
      float top =
          y - h * bell(u * (u < 0 ? .92f + .27f * sinf(x) : 1.12f + .31f * cosf(x))) + 1.6f * fb(i * .012f, y);
      float d = j - top;
      if (d < 0)
        return;
      float v = d / h,
            k = u - (.39f + .23f * sinf(.035f * x)) * v - (.033f + .061f * cosf(x)) * sinf((6 + sinf(x)) * v);
      float dark = step(-.02f, .015f, k) * step(1.51f, .24f, u) * step(1.03f, .22f, v);
      float r = fb(.005f * i, .012f * j);
      float ripple = sinf(.34f * j + .15f * i + .0017f * d * d + 9 * r + 3 * fb(i * .011f, j * .011f));
      float wave = ripple * 9 + hash(i, j) * 9 + 14 * r;
      C lit = mix(rgb(0xffec90), rgb(0xeb7023), sat(.12f + .75f * v + abs(u) * .27f));
      C shadow = mix(rgb(0xbb4931), rgb(0x642c4a), sat(.36f + .75f * bell(v / .57f) - .46f * v));
      C c = mix(lit, shadow, dark) + wave * (front ? .85f : .32f);
      c += C(81, 61, 32) * bell(d / 5.f);
      p = mix(c, rgb(0xffcc76), air);
    });
  }
  void dunes() {
    sky({885, 501}, 53, 0x082e54, 0x3989a9, 0xffbf6a, .44f);
    range(690, 94, 1.28f, rgb(0xc6816b), rgb(0xffdb90), 8);
    dune(624, 746, 304, 114, .68f);
    dune(1433, 734, 288, 125, .61f);
    pyramid(1300, 711, 170, .35f);
    pyramid(835, 706, 153, .29f);
    pyramid(1079, 730, 286, .04f);
    dune(309, 763, 395, 128, .32f);
    dune(1768, 772, 492, 213, .18f);
    for (int i = 0; i < 35; i++) {
      float x = rnd(285, 1520);
      palm(x, 768, rnd(19, 64), rnd(-.31f, .31f), rgb(0x675239), rgb(0xda9e23));
    }
    dune(725, 782, 326, 57, .24f);
    palm(1263, 780, 125, -.18f, rgb(0x292934), rgb(0xe4b932));
    palm(1304, 788, 93, .27f, rgb(0x34342c), rgb(0xe5bd2e));
    rect(0, 770, W, 970, [&](float x, float y, C &p) {
      float t = y - 770, r = fb(x * .031f, y * .48f);
      if (t < 6 + 7 * noise(.016f * x, 5) + 5 * r)
        return;
      C refl = pixel(x, max(0, int(770 - t * (.83f + r * .72f))));
      C c = mix(rgb(0x96f4d6), rgb(0x007b9d), step(0, 118, t));
      p = mix(c, refl, .55f * bell(t / 87)) + r * 36.f +
          C(228, 162, 94) * bell((x - 903) / 152) * step(.04f, .28f, r);
    });
    dune(45, 937, 531, 297, .05f);
    dune(1527, 961, 296, 207, .04f);
    oval(632, 917, 161, 11, rgb(0xb66628));
    oval(632, 911, 142, 13, rgb(0xffb73b));
    palm(665, 913, 283, -.31f, rgb(0x1c2632), rgb(0xc5a21f));
    palm(565, 914, 196, .24f, rgb(0x23222b), rgb(0xe5be32));
    for (int i = 0; i < 26; i++)
      grass(rnd(519, 728), rnd(913, 925), rnd(11, 36), mix(rgb(0x49371e), rgb(0xe7b42e), rnd()), .76f);
    dune(1309, 1025, 974, 130, .02f, true);
    dune(213, 1114, 583, 232, 0, true);
    palm(1858, 996, 553, -.30f, rgb(0x0c1e27), rgb(0x9f9022));
    for (int n = 0; n < 162; n++) {
      float x = n % 2 ? rnd(1610, 2030) : rnd(-50, 688);
      float y = rnd(940, 1013) + .11f * abs(x - 509) * step(778, 681, x) + 22 * sinf(x * .024f);
      oval(x + 24, y, 32, 4, rgb(0x8a3229), .31f);
      grass(x, y, rnd(15, 74), mix(rgb(0x77322b), rgb(0xf6a124), rnd()), .86f);
    }
    glow(868, 687, 335, 78, C(45, 32, 14));
  }

  // A cap of hard stone sits over a fluted wall and a sloping apron of debris.
  void mesa(float x, float base, float w, float h, float air, float seed) {
    rect(x - 2.7f * w, base - h - 36, x + 2.7f * w, base + 18, [&](float i, float j, C &p) {
      float u = (i - x) / w, v = (j - base + h) / h;
      float n = fb(i * .075f, j * .025f), rock = fb(i * .027f, j * .011f);
      float strata = j + 5 * fb(i * .004f, j * .009f) + 4 * n;
      float top = .022f * floorf(1.7f * noise(6 * u, seed) + .78f) + .026f * n;
      float edge = abs(u + .074f * rock + .068f * n);
      float cap = step(.048f, .021f, v - top);
      float width =
          .60f + .22f * v + .023f * cap + .19f * step(.55f, .68f, v) + 1.41f * sq(step(.62f, 1.13f, v));
      width += .027f * noise(j * .023f, seed) + .061f * rock;
      if (edge > width || v < top || v > 1 - .056f * edge + .03f * rock)
        return;
      float k = i + 3 * n + 4 * fb(i * .019f, j * .012f) + std::signbit(u) * v * v * 11;
      float pillar = noise(k * .044f, seed) + .42f * noise(k * .16f, seed);
      float layer = noise(strata * .067f, seed) * .56f + noise(strata * .51f, seed) * .32f;
      float a = x > 1270 ? -u : u;
      float light = step(-.065f, .03f, a - .11f + rock * .22f + pillar * .36f);
      light = sat(light * (.61f + pillar * .86f) + n * .4f + layer * .42f + cap * .20f);
      light += .56f * bell((v - top) * h / 5) + .32f * step(.74f, .97f, v);
      C stone = mix(rgb(0x412343), rgb(0xe04b27), sat(light + .13f + rock * .27f));
      stone += C(55, 67, 37) * sq(sat(light)) + C(42, 18, 16) * (v + pillar + layer) + n * 21;
      stone += C(57, 35, 19) * step(.9f, 1, edge / width) * step(-.8f, 1, a);
      p = mix(stone, rgb(0xff9355), sat(air + .19f * sq(v)));
    });
  }
  void cactus(P root, float h) {
    float w = .095f * h;
    C dark = rgb(0x112531), lit = rgb(0x748240);
    auto stem = [&](P a, P b, float d) {
      line(a, b, d, dark);
      for (float i : {-.29f, -.04f, .19f, .36f}) {
        P q(d * i, 0);
        line(a + q, b + q, d * .108f, mix(dark, lit, .47f + i));
      }
      P q(.42f * d, 0);
      line(a + q, b + q, 1.65f, rgb(0xffb743));
    };
    stem(root, root - P(0, h), w);
    for (float s : {-1.f, 1.f}) {
      P a = root - P(0, h * rnd(.29f, .59f)), b = a + P(s * rnd(.15f, .23f), -.13f) * h;
      arc(a, P(b.x, a.y), b, w * .72f, w * .67f, dark);
      arc(a - P(0, .025f * h), P(b.x, a.y - .025f * h), b, w * .12f, w * .09f, lit);
      stem(b, b - P(0, h * rnd(.095f, .24f)), w * .65f);
    }
  }
  void canyon() {
    sky({1236, 573}, 47, 0x101c43, 0x548fac, 0xffaa61, .91f);
    for (int i = 0; i < 3; i++)
      range(690 + i * 17, 139 - i * 29, 1.32f, mix(rgb(0x994264), rgb(0xffb477), .72f - i * .22f),
            rgb(0xffbf75), 8 + i);
    for (int i = 0; i < 16; i++) {
      float x = rnd(-120, 2000);
      mesa(x, 674, rnd(23, 92), rnd(42, 164), .73f, i);
    }
    rect(0, 650, W, 1060, [&](float x, float y, C &p) {
      float r = fb(x * .016f, y * .074f);
      float v = (y - 650) / 358;
      float center = 1180 - 286 * v + (.15f + v) * 373 * sinf(5.2f * logf(v + .24f) + .95f);
      float k = abs(x - center + 33 * r) - 25 - 189 * v;
      C ground = mix(rgb(0xffb466), rgb(0x702338), sat(.23f + v + r * .65f + fb(x * .004f, y * .029f)));
      ground += C(91, 61, 28) * bell(k / 21);
      float wave = fb(.026f * x, .56f * y);
      C water = mix(rgb(0x51e3e3), rgb(0x174566), sat(v * 1.15f + r + wave * .4f));
      water += C(87, 120, 117) * (step(.13f, .32f, wave) + .45f * bell(k / 8));
      water += C(158, 78, 31) * bell((x - 1181) / 130);
      p = mix(mix(water, ground, step(-2, 1, k)), rgb(0xffaf64), .46f * bell(v / .23f));
    });
    mesa(510, 731, 240, 243, .38f, 11);
    mesa(1389, 732, 62, 182, .35f, 8);
    mesa(990, 708, 144, 259, .108f, 9);
    mesa(1119, 713, 43, 234, .163f, 17);
    mesa(784, 754, 72, 168, .24f, 18);
    mesa(1520, 783, 201, 262, .144f, 17);
    mesa(328, 831, 353, 376, .09f, 55);
    mesa(59, 888, 236, 624, .014f, 65);
    mesa(1710, 826, 89, 273, .08f, 6);
    mesa(1924, 836, 312, 506, .016f, 73);
    glow(1223, 606, 235, 112, C(67, 41, 18));
    for (int i = 0; i < 1327; i++) {
      float x = rnd(-20, W), y = rnd(801, 916);
      if (abs(x - 949) < 319 + 76 * sinf(y * .018f) || abs(x - 949) > 491 + 129 * noise(y * .021f, 13))
        continue;
      float size = rnd(.5f, 5.2f);
      oval(x, y, size, size * .53f, rgb(0x51213a), .8f);
      oval(x, y - size * .31f, size * .9f, size * .32f, rgb(0xf4984c), .8f);
    }
    rect(0, 761, W, H, [&](float x, float y, C &p) {
      float off = y - 934 + 125 * sq((x - 911) / 950) + 33 * fb(x * .009f, 10) + 14 * sinf(x * .009f);
      if (off < 0)
        return;
      float stone = fb(x * .018f, y * .049f), grit = fb(x * .11f, y * .41f);
      float ledge = off + 23 * stone;
      C rock = mix(rgb(0x391835), rgb(0xff7941), sat(.62f + stone * .85f + grit * .41f - .002f * off));
      rock += C(71, 59, 29) * bell(off / 21.f);
      rock *= 1.f - .45f * step(84, 89, ledge) * step(201, 131, ledge);
      p = rock;
    });
    cactus({232, 941}, 371);
    cactus({381, 909}, 160);
    cactus({1739, 932}, 198);
    for (int i = 0; i < 228; i++) {
      float x = i % 2 ? rnd(-20, 624) : rnd(1600, 1960);
      grass(x, rnd(917, 1132), rnd(16, 81), mix(rgb(0x241127), rgb(0xcd4d29), rnd()), 1.05f);
    }
  }

  void volcano() {
    rect(0, 0, W, H, [&](float x, float y, C &p) {
      float u = fb(x * .003f, y * .005f);
      float v = fb(.006f * x + u, .006f * y + u);
      float w = fb(.015f * x + 2 * v, .015f * y + 2 * v);
      p = mix(rgb(0x070c25), rgb(0x46325c), sat(y / 649 + u));
      p += C(193, 37, 33) * step(281, 763, y + 130 * v);
      p += C(20, 49, 90) * step(.095f, .48f, v) * bell((x - 1708) / 535);
      float rise = 458 - y;
      float radius = 34 + rise * .76f;
      float d = abs(x - 1061 + rise * .87f + u * 188 + v * 103 + w * 29);
      float cloud = step(radius + 56, radius - 12, d) * step(472, 386, y);
      float hot = bell((d - radius * .44f) / (78 + max(0.f, rise) * .5f));
      float flare = hot * sat(.93f - rise / 514 + u + .69f * v + w * .55f);
      C smoke = rgb(0x201329) + C(80, 65, 68) * (u + v + .42f * w + .18f) + C(241, 39, 14) * sq(flare);
      smoke += C(173, 31, 12) * bell(rise / 245) * (.72f + v);
      p = mix(p, smoke, cloud);
    });
    for (int i = 0; i < 660; i++) {
      float x = rnd(0, W), y = rnd(0, 470);
      if (abs(x - 1061 + (458 - y) * .87f) < 56 + (458 - y) * .83f)
        continue;
      float s = rnd(.28f, 1.34f);
      oval(x, y, s, s, rgb(0xabe1ff), rnd(.25f, .75f));
    }
    for (int i = 0; i < 4; i++)
      range(779 + i * 27, 211 - i * 24, 1.53f, mix(rgb(0x792849), rgb(0x1b1633), i * .32f), rgb(0xfa4520),
            i + 11);
    for (int i = 0; i < 380; i++) {
      float k = rnd(-1, 1), height = rnd(12, 171) * (.95f - .51f * abs(k)), dx = k * rnd(91, 269);
      P a(1062 + rnd(-44, 44), 452), b = a + P(dx * .51f, -2 * height), c = a + P(dx, 13);
      float life = rnd(.11f, 1.03f), r = rnd(.69f, 3.1f);
      for (int j = 0; j < 106; j++) {
        float t = life * j / 106;
        P q = mix(mix(a, b, t), mix(b, c, t), t);
        if (rnd() < t * .87f)
          continue;
        oval(q.x, q.y, r * .69f, r * 1.31f, mix(rgb(0xff300c), rgb(0xffd546), sq(rnd())));
      }
    }
    glow(1062, 428, 196, 164, C(118, 39, 9));
    glow(1062, 436, 108, 61, C(234, 139, 37));
    // Parameterize lava channels in coordinates that spread with the slope.
    rect(0, 427, W, 911, [&](float x, float y, C &p) {
      float v = (y - 442) / 433, dx = x - 1060;
      float r = fb(.017f * x, .018f * y), n = fb(.058f * x, .078f * y);
      float top = 442 + 25 * r + 13 * n;
      float width = 84 + 415 * v + 322 * v * v + 78 * r + 29 * n;
      if (abs(dx) > width || y < top)
        return;
      float u = dx / (.52f + v * 1.84f);
      float ridge = fb(u * .037f, y * .011f) + .37f * n;
      float side = step(.58f, 1, abs(dx) / width);
      C c = mix(rgb(0x0d1023), rgb(0x692039), sat(.38f + ridge * 1.45f + side * .41f + .53f * r));
      c += C(78, 100, 185) * side * step(-.32f, .54f, ridge) * step(0, 138, dx);
      float d = 1e4f;
      for (int i = -4; i <= 4; i++) {
        float t = fb(y * .018f, i + 93, 4);
        float river = 30 * i + 56 * t + v * 42 * i + 18 * sinf(v * 10 + i * 53);
        float dist = abs(u - river + 11 * n + 4 * r);
        float strength = i % 3 == 0 ? 1.f : step(-.29f, .15f, t - v * .53f + .15f);
        d = min(d, dist / (.03f + strength * (1.05f + .64f * r)));
      }
      d = min(d, (y - top) * .22f);
      float heat = bell(d / 6) * (.84f + .47f * n + .43f * r);
      c += C(144, 7, 0) * bell(d / 19) + C(290, 64, 1) * heat + C(115, 128, 33) * sq(heat);
      c += C(213, 41, 11) * bell(v / .18f) + C(139, 24, 2) * step(.55f, 1, v);
      p = c;
    });
    rect(0, 767, W, H, [&](float x, float y, C &p) {
      float r = fb(.012f * x, .047f * y), u = fb(.03f * x, .11f * y), v = fb(.074f * x, .25f * y);
      float t = y - 808 - 16 * r + 19 * sq((x - 925) / 943);
      if (t < 0)
        return;
      float edge = t - 127 + 104 * sq((x - 1174) / 844) + 42 * r + 19 * u;
      float heat = step(21, 0, edge) * step(-.32f, .17f, r + .49f * u + .44f * v - .07f);
      float fissure = step(.035f, .006f, abs(r + .52f * u + .19f * v)) * step(.08f, .23f, u);
      C rock = mix(rgb(0x0d0e21), rgb(0x613046), sat(.53f + u + r + v * .6f));
      rock += C(90, 35, 25) * bell(edge / 21) + C(67, 46, 37) * bell((y - 980) / 54) * bell((x - 1348) / 528);
      rock += C(162, 27, 7) * step(12, -4, edge) * sat(.58f + v + r);
      p = rock + C(224, 50, 7) * (heat + fissure) + C(154, 103, 21) * sq(heat);
    });
    glow(1063, 461, 174, 52, C(172, 51, 9));
    glow(1060, 837, 506, 66, C(86, 24, 2));
    for (int i = 0; i < 490; i++) {
      float x = rnd(0, W), y = rnd(545, 948), r = rnd(.5f, 2.6f);
      line(P(x, y), P(x + r * .87f, y - 2 * r), r, rgb(0xff8121), .3f);
      glow(x, y, r * 3, r * 3, C(119, 22, 3));
    }
  }

  void acacia(float x, float y, float h, C dark, C lit) {
    P a(x, y), b = a + P(rnd(-.14f, .14f), -.32f) * h, c = b + P(rnd(-.09f, .12f), -.29f) * h;
    line(a, b, h * .076f, dark, h * .049f);
    line(b, c, h * .052f, dark, h * .034f);
    for (int i = 0; i < 19; i++) {
      float k = rnd(-1, 1);
      P start = mix(b, c, rnd(.13f, 1)), mid = c + P(k * rnd(.21f, .73f), rnd(-.29f, .14f)) * h;
      P end = c + P(k * .84f, rnd(-.44f, -.30f) + .16f * k * k) * h;
      arc(start, mid, end, h * .022f, h * .005f, dark);
      arc(mix(mix(start, mid, .7f), mix(mid, end, .7f), .7f), mix(mid, end, .6f) + P(h * .16f, 0),
          end + P(h * .11f, 0), h * .008f, h * .003f, dark);
      for (int j = 0; j < 9; j++) {
        P tip = end + P(rnd(-.19f, .19f), rnd(-.074f, .059f)) * h;
        line(mix(mid, end, .77f), tip, h * .011f, dark, .5f);
        for (int n = 0; n < 36; n++) {
          float u = rnd(-1, 1), v = rnd(-.87f, .79f) * (1 - .74f * u * u);
          float size = max(.46f, rnd(.006f, .039f) * h);
          P p = tip + P(u * .166f, v * .088f) * h;
          float sun = step(.09f, .86f, v) * rnd(.16f, .84f);
          C col = mix(dark, lit, sun);
          oval(p.x, p.y, size * 1.31f, size * .52f, col);
          oval(p.x + size, p.y + size * .51f, size * .53f, size * .37f, col);
          for (int l = 0; l < 4; l++)
            oval(p.x + rnd(-1.76f, 1.76f) * size, p.y + rnd(-1.16f, 1.16f) * size, size * .23f, size * .18f,
                 col);
        }
      }
    }
  }
  void elephant(P root, float s, float gait, bool calf) {
    auto pt = [&](float x, float y) { return root + P(x, y) * s; };
    C shade = rgb(0x29152b), light = rgb(0x7d3030), rim = rgb(0xffac41);
    auto limb = [&](float x, float k, C c) {
      P a = pt(x, -64), b = pt(x + k * .34f, -28), foot = pt(x + k, -4);
      line(a, b, 24 * s, c, 16 * s);
      line(b, foot, 16 * s, c, 14 * s);
      oval(foot.x + s, foot.y + s, 9 * s, 5 * s, c);
    };
    limb(-32, gait * 24, shade);
    limb(28, -gait * 17, shade);
    arc(pt(-43, -80), pt(-65, -63), pt(-60, -25), 3 * s, 1.5f * s, shade);
    line(pt(-60, -28), pt(-63, -21), 3 * s, shade, 1 * s);
    auto body = [&](float x, float y, float w, float h, C c) {
      P a = pt(x, y);
      oval(a.x, a.y - 1.5f * s, w * s, h * s, rim);
      oval(a.x, a.y, w * s, h * s, c);
    };
    body(-5, -70, 52, 38, shade);
    body(26, -75, 30, 34, shade);
    body(50, -79, 24, 28, shade);
    limb(-36, -gait * 14, shade);
    limb(34, gait * 15, shade);
    arc(pt(60, -78), pt(74, -69), pt(75, -30), 20 * s, 8 * s, shade);
    arc(pt(75, -30), pt(77, -8), pt(92, -22 - gait * 11), 8 * s, 4 * s, shade);
    if (!calf) {
      arc(pt(61, -57), pt(86, -42), pt(96, -65), 5 * s, .5f * s, rgb(0xffbe61));
      arc(pt(58, -53), pt(82, -38), pt(95, -56), 4 * s, .4f * s, rgb(0xf4994c));
    }
    arc(pt(42, -89), pt(27, -116), pt(15, -76), 19 * s, 22 * s, mix(light, shade, .62f));
    arc(pt(15, -76), pt(18, -65), pt(31, -49), 22 * s, 7 * s, mix(light, shade, .62f));
    arc(pt(40, -90), pt(15, -102), pt(9, -74), 1.6f * s, .4f * s, light);
    arc(pt(70, -90), pt(77, -68), pt(78, -38), 1.4f * s, .1f * s, rim);
    P eye = pt(61, -77);
    oval(eye.x, eye.y, 1.58f * s, 1.08f * s, rim);
  }
  void savanna() {
    sky({1024, 629}, 155, 0x1a1336, 0xb93244, 0xf98223, .73f);
    rect(0, 0, W, 791, [&](float x, float y, C &p) {
      float streak = fb(x * .003f, y * .038f) + .24f * noise(x * .013f, y * .13f);
      float d = length(P(x, y) - P(1024, 629));
      p = mix(p, rgb(0xfc5a22), step(.06f, .36f, streak) * .61f * step(335, 718, y));
      p += C(24, 16, -29) * bell(d / 485);
    });
    for (int i = 0; i < 3; i++)
      range(729 + i * 22, 118 - i * 25, 1.39f, mix(rgb(0xcc4f35), rgb(0x6c2536), i * .36f), rgb(0xff9d30),
            i + 11);
    rect(0, 744, W, H, [&](float x, float y, C &p) {
      float r = fb(.017f * x, y * .12f);
      p = mix(rgb(0xea7430), rgb(0x36132b), sat((y - 750) / 199 + r));
    });
    for (int i = 0; i < 14; i++)
      acacia(rnd(-30, 1920), 761, rnd(21, 94), rgb(0x833334), rgb(0xf87124));
    acacia(1341, 765, 167, rgb(0x5d2434), rgb(0xb74b21));
    acacia(167, 890, 487, rgb(0x160f21), rgb(0x731e1e));
    acacia(1692, 841, 334, rgb(0x311427), rgb(0x9c3924));
    glow(1048, 701, 379, 129, C(113, 49, 4));
    elephant({788, 819}, 1.19f, -.72f, false);
    elephant({928, 819}, .61f, .62f, true);
    elephant({1089, 822}, 1.57f, .86f, false);
    rect(0, 773, W, H, [&](float x, float y, C &p) {
      float d = y - 812 + 63 * sq((x - 954) / 919) + 26 * fb(x * .009f, 9);
      if (d < 0)
        return;
      float r = fb(.012f * x, y * .057f);
      C c = mix(rgb(0x130e20), rgb(0xce4522), sat(.18f + r + d * .002f));
      p = c + C(87, 41, 4) * bell((d - 133) / 51) + C(31, 17, 4) * bell(d / 19);
    });
    for (int y = 800; y < 1152; y++) {
      for (int i = 0; i < 105; i++) {
        float x = rnd(0, 1920), h = rnd(5, 19) * (1 + .007f * (y - 800));
        float d = y - 969 + 23 * sinf(x * .011f) + 54 * sq((x - 1212) / 732) + 53 * fb(x * .013f, y * .023f);
        h *= 1 - .91f * step(98, 45, abs(d));
        float r = noise(.018f * x, .028f * y) + rnd(-.32f, .29f);
        float k = sat(.47f + r - .002f * (y - 796) + .11f * sinf(x * .028f));
        C c = mix(rgb(0x1b0f1f), rgb(0xfe932d), k * k);
        P a(x, y), b = a + P(rnd(-.16f, .72f) * h, -h);
        line(a, b, h * .059f + 1, c, .34f);
        if (rnd() < .15f) {
          C col = mix(c, rgb(0xffb332), k);
          line(b, b + P(.22f, -.31f) * h, 1 + h * .062f, col, .62f);
        }
      }
    }
    for (int i = 0; i < 19; i++) {
      float x = rnd(762, 1183), y = 397 - 91 * bell((x - 933) / 108) + rnd(-26, 25), w = rnd(5, 17);
      for (float s : {-1.f, 1.f})
        arc({x, y}, {x + s * w * .42f, y - w * .66f}, {x + s * w, y - w * .46f}, w * .18f, .29f, rgb(0x38152b));
    }
  }

  void stalk(float x, float foot, float w, float lean, C dark, C lit) {
    float segment = w * rnd(3.8f, 6.2f), phase = rnd(0, segment);
    for (int y = 0; y <= min(H - 1, int(foot)); y++) {
      float cx = x + (foot - y) * lean + .17f * w * sinf(.006f * y + x);
      float v = glm::fract((y + phase) / segment);
      float radius = w * .5f * (.95f + .05f * sq(2 * v - 1) + .078f * bell((v - .055f) / .042f));
      for (int i = max(0, int(cx - radius)); i < min(W, int(cx + radius + 1)); i++) {
        float t = (i - cx) / radius * (x > 1000 ? -1 : 1);
        float streak = fb(.53f * (i - cx), y * .009f, 4);
        float light = .87f * bell((t - .74f) / .44f) + .26f * bell((t + .86f) / .34f);
        light += streak * .32f + fb(.044f * i, .012f * y, 4) * .25f;
        light += .64f * bell((v - .032f) / .018f) - .4f * bell((v - .059f) / .013f);
        pixel(i, y) = mix(dark, lit, sat(light));
      }
    }
    for (float y = segment - phase; y < foot; y += segment) {
      P a(x + (foot - y) * lean + .17f * w * sinf(.006f * y + x), y);
      float side = rnd() < .5f ? 1.f : -1.f;
      P mid = a + P(1.8f * side, -1.68f) * w, end = mid + P(side * 2.39f, -.59f) * w;
      arc(a, mid, end, .079f * w, .49f, dark);
      for (int i = 0; i < 17; i++) {
        float t = rnd(.29f, 1);
        P p = mix(mix(a, mid, t), mix(mid, end, t), t);
        P tip = p + P(side * rnd(.43f, 2.24f), rnd(-1.62f, 1.8f)) * w;
        P bend = mix(p, tip, .49f) - P(0, w * .34f);
        C c = mix(dark, lit, rnd(.04f, .72f));
        arc(p, mix(p, bend, .55f), bend, .46f, w * .23f, c, 4);
        arc(bend, mix(bend, tip, .62f), tip, w * .23f, .31f, c, 4);
      }
    }
  }
  void lightbox(float x, float y, float w) {
    C frame = rgb(0x391f20);
    line({x, y - w}, {x, y + 2 * w}, w * .19f, frame);
    line({x - w, y - w}, {x + w, y - w}, w * .35f, frame);
    line({x - .72f * w, y + w}, {x + .72f * w, y + w}, w * .29f, frame);
    for (int i = -1; i <= 1; i += 2)
      line({x + i * w * .62f, y - w}, {x + i * w * .62f, y + w}, w * .17f, frame);
    oval(x, y, w * .61f, w * .88f, rgb(0xff9b19));
    glow(x, y, 1.86f * w, 1.86f * w, C(91, 48, 5));
    glow(x, y, .54f * w, .83f * w, C(161, 125, 72));
  }
  void shrine(float x, float y) {
    C wood = rgb(0x8a2722), shade = rgb(0x331d29), light = rgb(0xfa5c2a);
    line({x, y - 199}, {x, y - 259}, 5, shade, 2);
    for (int i = 0; i < 6; i++)
      oval(x, y - 215 - 6 * i, 10 - i, 3, rgb(0xe3a335));
    for (int i = 2; i >= 0; i--) {
      float base = y - i * 55, w = 97 - i * 23;
      for (int j = 0; j < 64; j++) {
        line({x - w, base - j}, {x + w, base - j}, 2, shade);
        if (j < 50)
          line({x - w * .83f, base - j}, {x + w * .83f, base - j}, 1.7f, mix(rgb(0xffb741), wood, j / 53.f));
      }
      for (float u : {-.96f, -.75f, -.34f, 0.f, .34f, .75f, .96f}) {
        float a = x + w * u;
        line({a, base}, {a, base - 64}, 8, wood);
        line({a - 3, base}, {a - 3, base - 64}, 2, light);
      }
      for (int j = 0; j < 5; j++)
        line({x - w, base - 7 - j * 8}, {x + w, base - 7 - j * 8}, 1.8f, shade);
      line({x - w - 6, base}, {x + w + 6, base}, 10, wood);
      line({x - w - 6, base - 4}, {x + w + 6, base - 4}, 2, light);
      float span = w + 37;
      for (int j = -span; j <= span; j++) {
        float v = abs(j) / span;
        float edge = base - 53 - 24 * powf(v, 5);
        float rise = 37 * sq(1 - v) + (i == 2 ? 19 * sq(1 - v) : 0);
        C tile = mix(rgb(0x10313b), rgb(0x49948a), sat(.21f + hash(j / 4, i) + .19f * (j < 0)));
        line({x + j, edge + 3}, {x + j, edge - rise - 8}, 1.6f, tile);
        line({x + j, edge + 4}, {x + j, edge + 10}, 1.56f, shade);
        oval(x + j, edge, 1.3f, 1.4f, rgb(0xffba50));
        oval(x + j, edge - rise - 8, 1.42f, 1.2f, rgb(0xd6da7c));
      }
      for (float s : {-1.f, 1.f})
        lightbox(x + s * (span - 21), base - 40, 8);
    }
  }
  void bamboo() {
    rect(0, 0, W, H, [&](float x, float y, C &p) {
      float mist = fb(.003f * x, .006f * y);
      p = mix(rgb(0x0a353e), rgb(0xa0eaa3), sat(.14f + y / 880 + mist * .65f));
    });
    for (int i = 0; i < 5; i++)
      range(784, 428 - 47 * i, .87f, mix(rgb(0x479b89), rgb(0x134c58), i * .22f), rgb(0xc3f28e), 32 + i);
    glow(979, 534, 386, 395, C(86, 74, 29));
    for (int i = 0; i < 55; i++) {
      float x = rnd(0, W);
      if (abs(x - 1056) < 245)
        continue;
      stalk(x, 859, rnd(9, 22), rnd(-.22f, .22f), rgb(0x226659), rgb(0x79be66));
    }
    glow(989, 650, 418, 288, C(73, 82, 39));
    shrine(1080, 729);
    rect(0, 647, W, H, [&](float x, float y, C &p) {
      float r = fb(.019f * x, y * .044f), v = fb(.069f * x, y * .115f);
      float k = y - 725, edge = k + 74 * sq((x - 1066) / 800) + 48 * r + 15 * v;
      if (edge < 0 && !(k >= 0 && abs(x - 1080) < 126))
        return;
      float d = abs(x - 1080 + 42 * sinf(k * .017f)) - 104 - k * .42f;
      C c = mix(rgb(0x072d32), rgb(0xadcd34), sat(.41f + r * 1.42f + v * .71f + .29f * bell(d / 97)));
      if (k >= 0 && d < r * 40 + 14 * v) {
        float stair = logf(1 + k / 241.f) * 22;
        float course = floorf(stair), part = glm::fract(stair + .053f * v);
        float block = glm::fract((x + 24 * course) / (69.f + k * .27f) + r * .035f);
        float light = .33f + v * .32f + r * .71f + hash(floorf(x / 54), course) * .14f;
        light +=
            .44f * step(.57f, .48f, part) - .19f * step(.94f, 1, block) + .28f * bell((part - .45f) / .062f);
        C stone = mix(rgb(0x153a39), rgb(0xf7d789), sat(light));
        c = mix(c, stone, step(11, -47, d + v * 37));
      }
      p = c;
    });
    for (int i = 0; i < 1136; i++) {
      float x = rnd(0, W), y = rnd(737, 1020);
      if (abs(x - 1080) < 161 + (y - 725) * .55f)
        continue;
      grass(x, y, rnd(12, 65), mix(rgb(0x0c4932), rgb(0x9cc73f), sq(rnd())), 1.14f);
    }
    for (int i = 0; i < 21; i++) {
      float x = rnd(-60, 1922);
      if (abs(x - 1070) < 372)
        continue;
      stalk(x, rnd(839, 998), rnd(29, 55), rnd(-.25f, .25f), rgb(0x062d32), rgb(0x6f9f39));
    }
    for (int i = 0; i < 5; i++) {
      float y = 789 + 33 * i;
      for (float s : {-1.f, 1.f})
        lightbox(1059 + s * (158 + 29 * i), y - 66, 12 + i);
    }
    rect(0, 0, W, H, [&](float x, float y, C &p) {
      float u = x + y * .68f + sq(y) * .00014f;
      float a = bell((u - 1412) / 241) * (.28f + fb(u * .027f, 8) * .55f) + .36f * bell((u - 1591) / 24);
      float dots = fb(x * .009f, y * .014f);
      p += C(192, 172, 58) * a * (.23f + .67f * bell((y - 511) / 286));
      p += C(79, 88, 32) * step(.08f, .41f, dots) * step(683, 889, y);
      p *= .57f + .43f * step(94, 496, y);
    });
    stalk(96, 1094, 98, .16f, rgb(0x021b25), rgb(0x426227));
    stalk(1779, 1094, 91, -.206f, rgb(0x041923), rgb(0x55722b));
    stalk(1903, 1114, 62, -.083f, rgb(0x041c25), rgb(0x39602a));
    rect(0, 870, W, H, [&](float x, float y, C &p) {
      float r = fb(x * .013f, y * .031f), v = fb(x * .048f, y * .16f);
      float k = y - 920 + 43 * sq((x - 1192) / 897) + 21 * r + 11 * v + 18 * sinf(x * .013f);
      if (k < 0)
        return;
      C c = mix(rgb(0x06312f), rgb(0x98ab39), sat(.42f + 1.08f * r + v * .57f));
      float stone = step(56, 35, abs(y - 992 + 26 * sinf(x * .008f)) + 27 * r + 15 * v);
      p = mix(c, mix(rgb(0x60532c), rgb(0xf0c072), sat(.65f + v + r)), stone);
    });
    for (int i = 0; i < 544; i++) {
      float x = rnd(-36, W), y = rnd(951, 1180);
      if (x > 761 && x < 1646 && y < 1088)
        continue;
      grass(x, y, rnd(36, 137), mix(rgb(0x021e29), rgb(0x659d32), sq(rnd())), 1.26f);
    }
    for (int i = 0; i < 279; i++) {
      float x = rnd(34, W), y = rnd(336, 976), r = rnd(.61f, 2.7f);
      glow(x, y, r * 3, r * 3, C(89, 94, 21));
      oval(x, y, r, r, rgb(0xf9ff9a), .78f);
    }
  }
};

int main() {
  struct World {
    const char *name;
    void (Scene::*draw)();
  };
  World worlds[] = {{"dunes.webp", &Scene::dunes},
                    {"canyon.webp", &Scene::canyon},
                    {"volcano.webp", &Scene::volcano},
                    {"savanna.webp", &Scene::savanna},
                    {"bamboo.webp", &Scene::bamboo}};
  int errors = 0;
#pragma omp parallel for reduction(+ : errors)
  for (int i = 0; i < 5; i++) {
    try {
      Scene scene(31);
      (scene.*worlds[i].draw)();
      scene.save(worlds[i].name, worlds[i].draw == &Scene::bamboo ? 86.f : 93.f);
    } catch (const std::exception &e) {
      fprintf(stderr, "%s: %s\n", worlds[i].name, e.what());
      errors++;
    }
  }
  return errors ? 1 : 0;
}
