// From the project root with Cairo, GLM and libwebp:
// nice -n 10 ionice -c 3 c++ -std=c++17 -O3 -fopenmp scripts/oceans.cpp -lcairo -lwebp -o "$TMPDIR/oceans"
// (cd client/public/voyage && nice -n 10 ionice -c 3 "$TMPDIR/oceans")
#include <algorithm>
#include <cairo/cairo.h>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <glm/glm.hpp>
#include <memory>
#include <random>
#include <stdexcept>
#include <vector>
#include <webp/encode.h>
using P = glm::vec2;
using C = glm::vec3;
using glm::mix;
using glm::smoothstep;
using std::abs;
using std::max;
using std::min;
constexpr int W = 1920, H = 1080;
constexpr float pi = 3.14159265f;
std::mt19937 rng;
float r(float a = 0, float b = 1) { return mix(a, b, float(rng()) / 4294967296.f); }
float sq(float t) { return t * t; }
float sat(float t) { return glm::clamp(t, 0.f, 1.f); }
float bell(float t) { return expf(-t * t); }
float hash(int i, int j) {
  unsigned k = i * 198491317u + j * 6542989u;
  k = (k ^ (k >> 16)) * 0x7feb352du;
  k = (k ^ (k >> 15)) * 0x846ca68bu;
  return float((k ^ (k >> 16)) & 65535) / 65536.f - .5f;
}
float n(float x, float y) {
  int i = floorf(x), j = floorf(y);
  float a = smoothstep(0.f, 1.f, x - i), b = smoothstep(0.f, 1.f, y - j);
  return mix(mix(hash(i, j), hash(i + 1, j), a), mix(hash(i, j + 1), hash(i + 1, j + 1), a), b);
}
float fb(float x, float y, int count = 6) {
  float z = 0, w = .68f;
  for (int i = 0; i < count; i++) {
    z += n(x, y) * w;
    float k = 1.74f * x + 1.1f * y;
    y = 1.74f * y - 1.1f * x;
    x = k;
    w *= .52f;
  }
  return z;
}
C rgb(int c) { return C(c >> 16, (c >> 8) & 255, c & 255); }
uint32_t pack(C c) {
  c = glm::clamp(c + .5f, 0.f, 255.f);
  return 0xff000000u | (int(c.r) << 16) | (int(c.g) << 8) | int(c.b);
}
std::vector<uint32_t> img(W *H);
cairo_surface_t *surface;
cairo_t *ctx;
C get(int x, int y) { return rgb(img[glm::clamp(y, 0, H - 1) * W + glm::clamp(x, 0, W - 1)] & 0xffffff); }
template <class F> void field(F sample, int first = 0, int end = H) {
  cairo_surface_flush(surface);
#pragma omp parallel for
  for (int j = first; j < end; j++)
    for (int i = 0; i < W; i++)
      img[j * W + i] = pack(sample(float(i), float(j)));
  cairo_surface_mark_dirty(surface);
}
void src(int c, float a = 1) {
  C v = rgb(c) / 255.f;
  cairo_set_source_rgba(ctx, v.r, v.g, v.b, a);
}
void stop(cairo_pattern_t *g, float p, int c, float a = 1) {
  C v = rgb(c) / 255.f;
  cairo_pattern_add_color_stop_rgba(g, p, v.r, v.g, v.b, a);
}
void use(cairo_pattern_t *g) {
  cairo_set_source(ctx, g);
  cairo_pattern_destroy(g);
}
void grad(P p, P q, int c, int d, float a = 1, float b = 1) {
  auto g = cairo_pattern_create_linear(p.x, p.y, q.x, q.y);
  stop(g, 0, c, a);
  stop(g, 1, d, b);
  use(g);
}
void glow(float x, float y, float w, float h, int col, float a) {
  cairo_save(ctx);
  cairo_translate(ctx, x, y);
  cairo_scale(ctx, w, h);
  auto g = cairo_pattern_create_radial(0, 0, 0, 0, 0, 1);
  stop(g, 0, col, a);
  stop(g, .38f, col, a * .58f);
  stop(g, 1, col, 0);
  use(g);
  cairo_rectangle(ctx, -1, -1, 2, 2);
  cairo_fill(ctx);
  cairo_restore(ctx);
}
void local(float x, float y, float s = 1, float angle = 0) {
  cairo_save(ctx);
  cairo_translate(ctx, x, y);
  cairo_rotate(ctx, angle);
  cairo_scale(ctx, s, s);
}
void done() { cairo_restore(ctx); }
void move(float x, float y) { cairo_move_to(ctx, x, y); }
void to(float x, float y) { cairo_line_to(ctx, x, y); }
void curve(float x, float y, float u, float v, float w, float h) { cairo_curve_to(ctx, x, y, u, v, w, h); }
void fill() { cairo_fill(ctx); }
void stroke(float w = 1) {
  cairo_set_line_width(ctx, w);
  cairo_stroke(ctx);
}
void poly(std::initializer_list<P> points) {
  for (P p : points)
    to(p.x, p.y);
  fill();
}
void rect(float x, float y, float w, float h) {
  cairo_rectangle(ctx, x, y, w, h);
  fill();
}
void line(float x, float y, float u, float v, float w = 1) {
  move(x, y);
  to(u, v);
  stroke(w);
}
void oval(float x, float y, float w, float h, float angle = 0) {
  local(x, y, 1, angle);
  cairo_scale(ctx, w, h);
  cairo_arc(ctx, 0, 0, 1, 0, 2 * pi);
  done();
  fill();
}
void birds(int count, float cx, float cy, float spread) {
  for (int i = 0; i < count; i++) {
    local(cx + r(-spread, spread), cy + r(-42, 42), r(.33, 1.1), r(-.55, .55));
    src(0x202440, .89);
    move(-20, -7);
    curve(-8, -6, -6, -6, 0, 1);
    curve(4, -6, 11, -6, 18, -5);
    curve(9, -5, 5, -2, 0, 5);
    to(-7, -2);
    fill();
    done();
  }
}
void sky(int top, int mid, int low, float base, float sun, float power) {
  field([=](float x, float y) {
    float u = x - sun, v = y - base + 92, d = sqrtf(sq(u) + sq(v));
    float m = fb(x * .0019f, y * .004f), f = fb(x * .004f, y * .011f + m * .8f);
    float t = (y + 42 * m) / base;
    C c = mix(rgb(top), rgb(mid), smoothstep(-.2f, .95f, t));
    c = mix(c, rgb(low), smoothstep(.48f, 1.f, t));
    float cloud = smoothstep(.055f, .19f, f + m * .55f);
    C tint = mix(rgb(top), rgb(low), smoothstep(.15f, 1.f, t + .2f - f));
    c = mix(c, tint + C(36, 29, 25), cloud * .88f);
    float ray = fb(atan2f(u, -v) * 8, 7, 4);
    c += C(91, 55, 21) * bell(d / 395) * (1 + ray * .5f) * power + C(100, 105, 91) * bell(d / 128) * power;
    return c + C(m * 16);
  });
}
void ridge(float base, float amp, int shade, int lit, int seed, float focus, float width) {
  for (int x = -1; x < W; x++) {
    float y = base - amp * (.74f + fb(x * .004f, seed)) * bell((x - focus) / width);
    float f = fb(x * .02f, seed + 4);
    grad({0, y}, {0, base}, shade, lit, .96f - f * .14f, .78);
    rect(x, y, 1, base - y + 2);
  }
}
// Reflections sample the finished skyline above the waterline. The apparent
// wavelength increases towards the camera.
void water(int base, int horizon, int deep, float light, float mirror) {
  field(
      [=](float x, float y) {
        float z = y - base, t = z / (H - base), s = .23f + t;
        float q = fb(x * .017f / s, logf(s) * 93);
        float k = fb(x * .008f, logf(s) * 28 + q * .57f);
        float u = x + q * 85 * s, v = base - 1 - max(0.f, z * (1 + k * .43f) + s * q * 148);
        C c = mix(rgb(horizon), rgb(deep), smoothstep(0.f, .95f, t + q * .1f));
        c += C(40, 65, 76) * (q + .62f * k);
        c = mix(c, get(u, v), mirror * (1 - .6f * t));
        c += C(112, 75, 53) * bell((u - light) / (.5f * z + 65)) * (.55f + q * 1.8f + k);
        return c + C(99, 112, 110) * smoothstep(.21f, .39f, q) * .51f;
      },
      base);
  for (int i = 0; i < 1550; i++) {
    float x = r(-20, W), y = r(base, H), z = (y - base) / (H - base);
    src(0xfffbe3, r(.03, .36) + .51f * bell((x - light) / 118));
    oval(x, y, r(1, 28) * (.22f + z), r(.25, 1.2));
  }
}
void bank(float y, float slope, int light, int shade, int dark, float jitter) {
  auto edge = [=](float x) { return y + slope * (x - 960) + jitter * fb(x * .008f, 14); };
  grad({0, y - 65}, {0, y + 130}, light, shade);
  for (int x = -2; x < W + 4; x += 2)
    to(x, edge(x));
  to(W, H);
  to(0, H);
  fill();
  for (int i = 0; i < 3200; i++) {
    float x = r(0, W), a = edge(x) + r(0, 205);
    src(r() < .65f ? dark : light, r(.06, .35));
    oval(x, a, r(.5, 8), r(.4, 1.9));
  }
}
void palm(float x, float y, float s, float angle) {
  local(x, y, s, angle);
  grad({-12, -150}, {17, -150}, 0x081f32, 0x844b35);
  move(-20, 0);
  curve(-10, -99, -62, -246, -12, -399);
  to(1, -399);
  curve(-35, -219, 11, -93, 21, 0);
  fill();
  for (int j = 0; j < 29; j++) {
    float h = j * 13.3f;
    float a = -18 * sinf(h * .0067f), w = 14 - h * .023f;
    src(0x071e28, .42);
    poly({{a - w, -h}, {a + w, -h - 6}, {a + w, -h}, {a - w, -h + 5}});
  }
  for (int j = 0; j < 16; j++) {
    local(-5, -385, r(.77, 1.19), r(-.04, .04));
    if (j % 2)
      cairo_scale(ctx, -1, 1);
    float t = (j / 2) / 7.f, L = r(180, 284) * (1 - .49f * t), h = mix(-178.f, 108.f, t),
          bend = r(84, 155) * (1 - .57f * t);
    int tint = j % 4 < 2 ? 0x11635c : 0x0b4142;
    auto leaf = [=](float u) { return P(L * u, h * u + bend * u * u); };
    for (float k = 0; k < 1; k += .021f) {
      P p = leaf(k), q = leaf(k + .043f);
      float f = r(.56, 1.13) * sinf(k * pi) * 65 + 7;
      src(r() < .48 ? tint : 0x062b34);
      move(p.x, p.y);
      to(q.x, q.y);
      curve(q.x + 12, q.y + f * .5f, q.x + 12, q.y + f * .71f, q.x + f * .37f, q.y + f);
      fill();
      src(r() < .3 ? 0x39825b : tint);
      poly({p, q, q + P(f * .5f, -f * .32f)});
    }
    src(0x071f2d);
    move(0, 0);
    curve(L / 3, h / 3, L * 2 / 3, (h * 2 + bend) / 3, L, h + bend);
    stroke(5);
    done();
  }
  src(0x112d30);
  for (int j = 0; j < 7; j++)
    oval(r(-24, 18), r(-392, -350), 11, 15, r(-1, 1));
  done();
}
void jungle(float, float, float);
void lagoon() {
  sky(0x123472, 0x48cbdb, 0xffd6ab, 657, 923, .86);
  glow(919, 560, 195, 169, 0xffff98, .82);
  src(0xffffdc);
  oval(919, 560, 46, 46);
  ridge(656, 152, 0x4aa8b0, 0x94d7ce, 4, 560, 311);
  ridge(656, 278, 0x205b7d, 0x378c91, 9, 324, 376);
  ridge(656, 194, 0x216b78, 0x6cb796, 12, 1656, 290);
  src(0xffd8a3);
  oval(1613, 650, 269, 11);
  for (int i = 0; i < 155; i++) {
    src(r() < .4 ? 0x21745d : 0x164a51);
    oval(r(1440, 1847), r(633, 644), r(8, 35), r(4, 24));
  }
  for (int i = 0; i < 8; i++)
    palm(r(1460, 1810), 633, r(.09, .3), r(-.64, .62));
  water(656, 0x087597, 0x23ebc9, 919, .09);
  glow(1169, 683, 125, 14, 0x013d68, .86);
  local(1158, 683, 1.04);
  src(0x112d49);
  poly({{-90, -16}, {93, -12}, {68, 0}, {-63, 1}});
  src(0xff6f31);
  poly({{-89, -16}, {93, -12}, {78, -6}, {-84, -11}});
  src(0x412c3c);
  line(6, -6, 6, -218, 3);
  line(6, -208, -88, -15);
  line(6, -208, 87, -13);
  grad({-67, -60}, {0, -31}, 0xff7431, 0xffedb6);
  move(1, -209);
  curve(-10, -121, -77, -91, -95, -33);
  to(1, -18);
  fill();
  grad({16, -138}, {74, -71}, 0xffffea, 0xffc964);
  move(13, -184);
  curve(46, -137, 88, -54, 80, -26);
  to(13, -20);
  fill();
  src(0xf44327);
  poly({{5, -216}, {-36, -210}, {5, -204}});
  done();
  for (int j = 0; j < 55; j++) {
    float a = r(0, 141);
    src(0xffd79c, .48f * (1 - a / 141));
    oval(1158 + r(-67, 62), 685 + a, r(3, 27), r(.5, 2));
  }
  birds(8, 813, 468, 89);
  for (int i = 0; i < 6; i++) {
    float z = i * 6;
    src(0xf2fff3, .23);
    move(-3, 712 + z);
    curve(790, 1158 + z, 1180, 764 + z, 1930, 841 + z);
    stroke(r(2, 11));
  }
  for (int i = 0; i < 2050; i++) {
    float x = r(0, W), y = 950 - .067f * (x - 960) + 21 * fb(x * .008f, 14);
    src(0xffffec, r(.08, .64));
    oval(x, y - r(0, 19), r(2, 23), r(.4, 3));
  }
  bank(950, -.067, 0xffdf9b, 0xb86e5c, 0x96354e, 21);
  palm(3, 1097, 1.96, .37);
  palm(204, 1107, 1.32, -.13);
  palm(1908, 1123, 2.13, -.18);
  for (int i = 0; i < 13; i++)
    jungle(i % 2 ? r(-30, 293) : r(1739, 1970), 1113, r(.35, 1.31));
}
void branch(float x, float y, float len, float angle, int layer, int color, int tip) {
  local(x, y, 1, angle);
  float w = len * .17f;
  grad({-w, 0}, {w, 0}, color, tip);
  line(0, 0, 0, -len, w * 1.7f);
  if (layer)
    for (int i = -1; i <= 1; i++)
      branch(0, -len * r(.64, 1), len * r(.57, .81), i * r(.31, .95) + r(-.28, .28), layer - 1, color, tip);
  else {
    src(tip);
    oval(0, -len, w * 1.09, w * 1.09);
  }
  done();
}
void fish(float x, float y, float s, float a, int color, int fin) {
  local(x, y, s, a);
  grad({-35, -8}, {-93, 34}, color, fin);
  move(-36, -6);
  curve(-95, -33, -92, -53, -78, 2);
  curve(-86, 54, -72, 25, -33, 8);
  fill();
  src(fin);
  move(-36, -16);
  curve(-41, -62, 12, -46, 25, -22);
  fill();
  poly({{-31, 14}, {3, 17}, {-31, 43}});
  grad({0, -29}, {0, 26}, fin, color);
  move(-58, 0);
  curve(-18, -45, 34, -33, 55, 0);
  curve(36, 28, -8, 47, -58, 0);
  cairo_clip(ctx);
  rect(-60, -32, 120, 68);
  for (int j = -39; j <= 24; j += 29) {
    for (int k = 0; k < 2; k++) {
      src(k ? 0xfff0bf : 0x1d1a37);
      move(j, -34);
      curve(j - 11, -12, j - 6, 18, j, 34);
      stroke(k ? 10 : 16);
    }
  }
  grad({-22, 6}, {5, 16}, fin, color);
  oval(-6, 10, 18, 8, -.31);
  src(0xffef9b);
  oval(33, -4, 8, 8);
  src(0x161026);
  oval(35, -4, 6, 6);
  src(0xffffff);
  oval(36, -6, 2, 2);
  done();
}
void reef() {
  field([](float x, float y) {
    float u = x - 884, d = sqrtf(u * u + sq(y + 102));
    float a = atan2f(u, y + 342), f = fb(a * 19, 5, 5);
    float wave = fb(x * .009f, y * .042f);
    float rays = (f + .48f) * bell(u / (390 + y * .59f));
    C c = mix(rgb(0x111340), rgb(0x0777ac), bell(d / 852));
    c += C(20, 137, 128) * rays * bell(y / 810) + C(66, 76, 85) * bell(d / 365);
    c += C(129, 123, 115) * bell(y / 129) * (wave + .24f);
    return c + C(6, 25, 38) * fb(x * .004f, y * .005f);
  });
  for (int i = 0; i < 77; i++) {
    float t = r(), x = 621 + 995 * t, y = 416 + 93 * sinf(t * 6) + r(-99, 115);
    local(x, y, r(.18, .58), r(-.32, .32));
    src(0x01274f, r(.27, .74));
    oval(0, 0, 29, 11);
    poly({{19, 0}, {44, -14}, {41, 12}});
    poly({{-13, -6}, {11, -19}, {6, 0}});
    done();
  }
  for (int j = 0; j < 3; j++) {
    int tile[] = {0x0c5072, 0x112f60, 0x120e3e};
    int lit[] = {0x157591, 0x126380, 0x323475};
    int coral[] = {0x117890, 0x3069a2, 0xba2e64};
    int tip[] = {0x2494a8, 0x8c59b8, 0xff9373};
    for (int l = 0; l < 53; l++) {
      float x = r(-50, W + 50), y = 782 + 123 * j - 435 * powf(abs((x - 999) / 1071), 2) + r(-46, 48);
      float size = r(50, 208);
      if (l % 3 == 0)
        branch(x, y - size * .24f, r(30, 81), r(-.5, .5), 4, coral[j], tip[j]);
      grad({x, y - size * .5f}, {x, y + size * .26f}, lit[j], tile[j]);
      oval(x, y, size * .68, size * .51, r(-.27, .27));
      src(tile[j]);
      rect(x - size * .56f, y + size * .19f, size * 1.12f, 510);
    }
  }
  bank(936, -.03, 0x399ab4, 0x0b3d68, 0x04204a, 38);
  for (int j = 0; j < 80; j++) {
    float x = r(0, W);
    if (x > 748 && x < 1630)
      continue;
    float y = 1017 - 154 * sq((x - 1024) / 911) + r(-15, 42);
    local(x, y, r(.54, 1.46), r(-.59, .59));
    for (int i = 0; i < 6; i++) {
      float h = r(32, 105);
      int tint = i % 2 ? 0xff8658 : 0xce559b;
      grad({0, 0}, {0, -h}, 0x43245b, tint);
      move(-16, 0);
      to(-22, -h);
      to(22, -h);
      to(14, 0);
      fill();
      src(0xffc586);
      oval(0, -h, 22, 10);
      src(0x571f53);
      oval(0, -h, 17, 7);
      cairo_translate(ctx, 21, 11);
      cairo_scale(ctx, .78, .78);
    }
    done();
  }
  for (float x : {33, 285, 612, 1722, 1875}) {
    branch(x, 1102, r(91, 161), r(-.31, .31), 5, 0x93155c, 0xff616a);
    branch(x + 74, 1108, 59, .21, 4, 0xf55532, 0xffda66);
  }
  fish(1066, 562, 1.28, .03, 0xff5522, 0xffc226);
  fish(918, 626, .8, -.19, 0xff5522, 0xffc226);
  fish(1196, 675, .59, -.22, 0xff5522, 0xffc226);
  for (int j = 0; j < 160; j++) {
    float x = r(0, W), y = r(0, H), w = r(1, 6);
    src(0x7ffbff, .28);
    cairo_arc(ctx, x, y, w, 0, 2 * pi);
    stroke(1);
    src(0xf4ffff, .55);
    oval(x - w * .46f, y - w * .49f, w * .28f, w * .21f);
  }
}
void cliff(float x, float y, float scale, int lit, int dark) {
  local(x, y, scale);
  for (int i = -9; i <= 9; i++) {
    float u = i * 37, v = abs(i) * 12 + r(-13, 14);
    local(u, v, r(.93, 1.14), r(-.13, .12));
    grad({-32, 0}, {30, 0}, lit, dark);
    poly({{-36, 13}, {-18, -2}, {26, 5}, {48, 238}, {-78, 248}});
    src(dark, .77);
    poly({{-18, -2}, {26, 5}, {48, 238}, {9, 205}});
    for (int j = 0; j < 12; j++) {
      float k = r(-31, 34), h = r(12, 210);
      src(j % 2 ? lit : dark, .32);
      line(k, h, k + r(-6, 1), h + r(12, 91), r(1, 5));
    }
    done();
  }
  done();
}
void wave(float x, float y, float s) {
  local(x, y, s);
  grad({0, -120}, {0, 112}, 0x45b6bc, 0x0c3153);
  move(-610, 65);
  curve(-195, 62, -36, -211, 72, -100);
  curve(-27, -133, 25, 47, 186, 91);
  to(185, 176);
  to(-610, 176);
  fill();
  for (int j = 0; j < 14; j++) {
    src(0x95efed, r(.11, .39));
    move(-469, 42 + j * 6);
    curve(-201, 22 + j * 3, -43, -166 + j * 2, 46, -109);
    stroke(r(1, 5));
  }
  for (int j = 0; j < 400; j++) {
    float t = r(), a = 72 - 324 * t - 153 * t * t - 205 * t * t * t,
          b = -100 - 333 * t + 1152 * t * t - 654 * t * t * t;
    float w = r(1, 11);
    src(0xffefce, r(.27, .82));
    oval(a + r(-8, 8), b + r(-12, 7), w * 1.6, w);
    src(0xd9fafa, r(.32, .9));
    oval(a, b - r(4, 77) * (1 - t), w * .28, w * .19);
  }
  done();
}
void lighthouse() {
  sky(0x0b1531, 0x483e64, 0xff9170, 738, 963, .72);
  glow(948, 666, 312, 149, 0xff9a64, .66);
  src(0xffef9e);
  oval(948, 660, 53, 53);
  ridge(734, 205, 0x272c57, 0x985574, 22, 287, 367);
  ridge(725, 149, 0x24234b, 0xba6767, 8, 1757, 335);
  water(728, 0x813e68, 0x052b4a, 948, .18);
  local(1104, 659, .83);
  grad({-38, 0}, {36, 0}, 0xffdaa2, 0x6a647a);
  poly({{-44, 3}, {-26, -202}, {26, -202}, {44, 3}});
  for (int i : {0, 86}) {
    float w = 38 - i * .087f, t = -58 - i;
    grad({-w, 0}, {w, 0}, 0xff5a28, 0x741935);
    poly({{-w - 3, t + 36}, {-w, t}, {w, t}, {w + 3, t + 36}});
  }
  src(0x171a35);
  rect(-42, -215, 84, 15);
  rect(-27, -249, 54, 39);
  poly({{-42, -249}, {0, -272}, {42, -249}});
  line(0, -270, 0, -287, 3);
  for (int i = 0; i < 6; i++)
    rect(-42 + i * 16, -231, 2, 19);
  rect(-42, -232, 84, 3);
  for (int i = 0; i < 3; i++) {
    rect(-6, -180 + 51 * i, 10, 19);
    src(0xffc963);
    rect(-5, -178 + 51 * i, 5, 13);
    src(0x171a35);
  }
  rect(-9, -32, 19, 32);
  src(0xffdf8c);
  rect(-23, -245, 46, 31);
  grad({0, -232}, {-945, -144}, 0xffdb88, 0xffd899, .65, 0);
  poly({{0, -245}, {-1050, -187}, {-1050, 8}, {0, -221}});
  glow(0, -230, 148, 145, 0xff7f2e, .65);
  glow(-6, -232, 84, 81, 0xffd760, .93);
  src(0xfffcea);
  oval(-7, -232, 15, 15);
  grad({42, 0}, {140, 0}, 0xf5af7c, 0x855868);
  rect(33, -49, 118, 53);
  src(0x381e3d);
  poly({{20, -45}, {59, -84}, {127, -84}, {165, -45}});
  rect(102, -92, 12, 33);
  for (int i = 0; i < 5; i++) {
    src(0xffdc69);
    rect(46 + 21 * i, -34, 10, 17);
  }
  done();
  birds(12, 794, 447, 175);
  cairo_save(ctx);
  cairo_rectangle(ctx, 0, 0, W, 790);
  cairo_clip(ctx);
  src(0x24203f);
  poly({{774, 792}, {894, 683}, {1035, 657}, {1192, 664}, {1377, 709}, {1528, 797}});
  cliff(1121, 645, 1, 0x9e5663, 0x24203f);
  done();
  for (int i = 0; i < 99; i++) {
    float x = r(835, 1494), y = 658 + sq((x - 1142) / 307) * 91 + r(-9, 15);
    src(r() < .45 ? 0x37263f : 0x5b3341);
    oval(x, y, r(17, 43), r(5, 22), r(-.23, .23));
  }
  for (int j = 0; j < 1350; j++) {
    float x = r(737, 1509), y = 792 + r(-12, 18);
    src(0xe3e4e5, r(.22, .61));
    oval(x, y, r(1, 14), r(.4, 3));
  }
  wave(65, 830, 1);
  wave(628, 903, 1.62);
  wave(1792, 945, 1.28);
  cliff(1434, 927, 1.52, 0x4f4057, 0x111b37);
  bank(938, -.034, 0x79515d, 0x0e1732, 0x10132c, 43);
}
void arch(float x, float y, float w, float h) {
  move(x - w, y);
  to(x - w, y - h);
  curve(x - w, y - h - 1.27f * w, x + w, y - h - 1.27f * w, x + w, y - h);
  to(x + w, y);
  fill();
}
void dome(float x, float y, float s) {
  local(x, y, s);
  grad({-95, 0}, {85, 0}, 0xffb789, 0x674163);
  rect(-90, -136, 180, 145);
  for (int i = -3; i <= 3; i++) {
    src(0x48264d);
    arch(i * 24, -57, 8, 36);
    src(0xffc167);
    arch(i * 24, -64, 5, 27);
  }
  src(0x2b2250);
  rect(-106, -142, 212, 18);
  for (int i = 5; i > 0; i--) {
    grad({-100, 0}, {70, 0}, 0xc193a8, 0x282752);
    if (i == 4 || i == 2)
      grad({-66, 0}, {32, 0}, 0x835583, 0x2c2b52);
    float w = i * 20;
    move(-w, -142);
    curve(-w, -174, -w, -225, 0, -253);
    curve(w, -225, w, -174, w, -142);
    fill();
  }
  src(0x2f1b46);
  rect(-12, -284, 24, 36);
  oval(0, -282, 15, 9);
  rect(-2, -306, 4, 25);
  rect(-8, -300, 16, 3);
  src(0xffcd91);
  rect(-5, -279, 10, 22);
  done();
}
void palace(float x, float y, float scale, int facade, int side) {
  local(x, y, scale);
  if (side < 0)
    cairo_scale(ctx, -1, 1);
  cairo_matrix_t warp;
  cairo_matrix_init(&warp, 1, -.49f, 0, 1, 0, 0);
  cairo_transform(ctx, &warp);
  grad({0, -175}, {235, 0}, facade, 0x301842);
  rect(0, -553, 262, 611);
  src(0x30142f);
  rect(-10, -568, 282, 18);
  rect(37, -617, 26, 62);
  for (int j = 0; j < 4; j++) {
    float v = -55 - j * 131;
    src(0x1a1741);
    rect(-6, v + 9, 273, 10);
    src(0xe39986, .72);
    rect(-8, v + 5, 271, 4);
    for (int k = 0; k < 5; k++) {
      float u = 32 + k * 48;
      src(0x2c193a);
      arch(u, v, 17, 62);
      if (r() < .62) {
        grad({u, v - 71}, {u, v}, 0xff7943, 0xffde85);
        arch(u, v, 12, 59);
        glow(u, v - 37, 38, 65, 0xff8537, .41);
      }
      src(0x1e1939);
      line(u, v, u, v - 68, 3);
      line(u - 15, v - 47, u + 15, v - 47, 3);
      rect(u - 19, v, 38, 5);
    }
  }
  done();
}
void venice() {
  sky(0x111144, 0x764c9d, 0xff9c69, 693, 1034, .28);
  for (int i = 0; i < 419; i++) {
    src(0xf4ddfd, r(.22, .87));
    oval(r(0, W), r(0, 438), 1.3, 1.3);
  }
  glow(807, 334, 163, 163, 0xffdf9c, .55);
  src(0xffefcc);
  oval(807, 334, 38, 38);
  for (int j = 0; j < 80; j++) {
    float x = r(280, 1729);
    src(0x6f4172);
    rect(x, r(545, 633), r(43, 98), 211);
  }
  dome(1177, 675, .76);
  dome(944, 674, .55);
  dome(1054, 680, 1.15);
  for (int i = 0; i < 7; i++) {
    float s = .44f * powf(1.36f, i);
    palace(858 - s * 295, 695, s, i % 2 ? 0xce5d54 : 0xc89168, -1);
    palace(1142 + s * 181, 695, s, i % 2 ? 0xae4453 : 0x915580, 1);
  }
  grad({0, 569}, {0, 713}, 0xfdb785, 0x381837);
  move(541, 738);
  curve(541, 507, 1352, 503, 1352, 738);
  to(1245, 738);
  curve(1245, 586, 670, 586, 670, 738);
  fill();
  src(0x321a3a);
  move(538, 731);
  curve(550, 485, 1350, 477, 1354, 732);
  stroke(12);
  for (int i = -13; i <= 13; i++) {
    float x = 946 + i * 25, y = 547 + 91 * sq(i / 13.f);
    line(x, y, x, y + 27, 6);
  }
  for (float x : {751, 1146}) {
    src(0x211438);
    rect(x - 3, 518, 6, 79);
    rect(x - 11, 502, 22, 31);
    src(0xffefa1);
    rect(x - 8, 506, 16, 23);
    glow(x, 518, 91, 102, 0xff7c19, .88);
  }
  grad({0, 614}, {0, 695}, 0x281335, 0xff8c60, .82, .28);
  move(702, 695);
  curve(725, 603, 1175, 603, 1213, 695);
  fill();
  water(695, 0x261331, 0x0c1f49, 1093, .86);
  local(1012, 804, .79, -.021);
  src(0x0a1023);
  move(-236, -62);
  curve(-173, -8, 172, -8, 234, -83);
  curve(209, 12, -165, 38, -236, -62);
  fill();
  src(0x101531);
  line(215, -52, 215, -115, 8);
  line(-139, -16, -162, -79, 5);
  line(-141, -22, -242, 16, 5);
  grad({0, -51}, {0, -16}, 0xf24431, 0x5c1837);
  poly({{-80, -24}, {-72, -43}, {43, -43}, {57, -24}});
  src(0x160f2c);
  line(-56, -34, -56, -79, 5);
  line(34, -34, 34, -79, 5);
  poly({{-82, -71}, {-42, -97}, {26, -97}, {64, -71}});
  src(0xffc356);
  line(-82, -70, 64, -70, 3);
  glow(-19, -59, 28, 22, 0xff9c2d, .82);
  rect(-22, -69, 7, 14);
  done();
  for (float x : {184, 278, 669, 1630, 1798}) {
    float y = r(775, 912);
    grad({x, 0}, {x + 34, 0}, 0xb47859, 0x26142a);
    rect(x, y - 192, 37, 207);
    src(0x3a1f38);
    oval(x + 18, y - 192, 18, 6);
    glow(x + 19, y + 12, 35, 69, 0x180d2a, .9);
  }
  for (float x : {296, 1648}) {
    src(0x372139);
    rect(x - 6, 506, 12, 224);
    src(0x120d36);
    rect(x - 24, 447, 48, 74);
    poly({{x - 39, 450}, {x, 419}, {x + 39, 450}});
    src(0xffdb77);
    rect(x - 17, 455, 34, 59);
    src(0x633030);
    rect(x - 3, 455, 6, 59);
    glow(x, 484, 116, 139, 0xff9226, .81);
  }
  grad({0, 917}, {0, 1080}, 0x845063, 0x201830);
  rect(0, 916, W, 164);
  for (int y = 918; y < 1090; y += 32) {
    src(0x381638);
    line(0, y, 1920, y, 5);
    src(0xffc587, .42);
    line(0, y + 5, 1920, y + 5, 2);
    for (int i = 0; i < 4; i++) {
      float x = 154 + i * 488 + r(-182, 213);
      src(0x160f28);
      line(x, y, x + 32, y + 31, 4);
    }
  }
}
void cascade(float x, float top, float height, float w) {
  local(x, top);
  grad({-w, 0}, {w, 0}, 0x37bdb2, 0xcff8de);
  move(-w, 1);
  curve(-w, 30, -w, height * .8f, -w * 1.53f, height);
  to(w * 1.4f, height);
  curve(w, height * .56f, w, 66, w, 0);
  fill();
  for (int i = 0; i < 450; i++) {
    float u = r(-w, w), f = fb(u * .084f, 15), offset = u * (.35f + f) + r(-11, 11);
    grad({0, 0}, {0, height}, f < 0 ? 0x9be3da : 0xfffbed, f < 0 ? 0x26959c : 0xcaffee, .71, .25);
    move(u, -1);
    curve(u, 59, u + offset * .26f, height * .54f, u + offset, height);
    stroke(r(.8, 5));
    float t = r();
    src(0xe8fff6, r(.15, .72));
    oval(u + t * t * offset, height * t, r(.4, 2), r(3, 18));
  }
  glow(0, height, w * 2.4f, 106, 0xe6fff8, .93);
  for (int i = 0; i < 270; i++) {
    float u = r(-w * 2.5f, w * 2.5f), v = height - r(0, 94) * bell(u / (w * 1.8f));
    src(0xd7fff4, r(.04, .14));
    oval(u, v, r(3, 28), r(4, 26));
  }
  done();
}
void tree(float x, float y, float w, int back, int front) {
  local(x, y, w);
  src(back);
  poly({{-4, 1}, {-3, -57}, {4, -57}, {4, 1}});
  for (int i = 0; i < 29; i++) {
    float u = r(-41, 41), v = -69 + .012f * u * u + r(-13, 14), a = r(9, 23);
    grad({0, v - a}, {0, v}, front, back);
    oval(u, v, a * 1.25, a);
  }
  done();
}
void jungle(float x, float y, float w) {
  local(x, y, w);
  for (int j = 0; j < 28; j++) {
    local(0, 0, r(.42, 1.25), r(-1.6, 1.6));
    int c = j % 3 ? 0x09775e : 0x70b240;
    grad({0, -113}, {0, 0}, c, 0x012433);
    move(0, 0);
    curve(-13, -59, -37, -76, 0, -142);
    curve(39, -86, 9, -27, 0, 0);
    fill();
    src(0x05202b, .46);
    poly({{0, 0}, {0, -141}, {14, -76}});
    for (int k = 0; k < 7; k++) {
      src(0x031b29, .54);
      line(0, -34 - k * 11, 14, -47 - k * 11, 1);
    }
    done();
  }
  done();
}
void waterfall() {
  field([](float x, float y) {
    float t = (x - 933) / (y + 600), ray = fb(t * 26, 7);
    C c = mix(rgb(0x094a54), rgb(0xedeb7b), bell(t * 2.9f));
    c += C(44, 54, 33) * ray + C(22, 38, 17) * fb(x * .003f, y * .006f);
    return c;
  });
  for (int j = 0; j < 3; j++) {
    float middle[] = {130, 340, 528};
    int shaded[] = {0x317575, 0x15595a, 0x14363c};
    int lit[] = {0x85c692, 0x61a872, 0x499869};
    for (int x = 0; x < W; x++) {
      float y = middle[j] + (202 - 48 * j) * fb(x * .004f, 19 + j) + 126 * bell((x - 897) / 292) -
                .00022f * sq(x - 960);
      float t = fb(x * .02f, j);
      grad({0, y}, {0, 844}, shaded[j], lit[j], .89f - .14f * t, 1);
      rect(x, y, 1, 856 - y);
    }
    for (int x = 0; x < W; x += 23) {
      float y = middle[j] + (202 - 48 * j) * fb(x * .004f, 19 + j) + 126 * bell((x - 897) / 292) -
                .00022f * sq(x - 960);
      tree(x, y + 19, r(.54, .91), shaded[j], lit[j]);
    }
    glow(911, 451 + j * 104, 948, 181, 0xdbffda, .52);
  }
  cliff(1049, 392, 1.84, 0x418564, 0x163c46);
  for (int i = 0; i < 127; i++) {
    float x = r(477, 1597);
    tree(x, 474 + abs(x - 1049) * .31f, r(.31, 1.03), 0x10533b, 0x72b845);
  }
  cascade(753, 536, 247, 39);
  cascade(1194, 479, 304, 32);
  cascade(1040, 429, 355, 91);
  for (float x : {-21, 1827}) {
    local(x, 0);
    cairo_scale(ctx, .42, 1);
    cliff(0, 69, 3.75, 0x246041, 0x0b3443);
    done();
    for (int i = 0; i < 52; i++) {
      float u = x + r(-418, 385), y = r(395, 801);
      src(0x123b32);
      rect(u - 7, y - 42, 14, 860 - y);
      tree(u, y, r(.8, 2.1), 0x0e4339, 0x458c40);
    }
  }
  for (int i = 0; i < 820; i++) {
    float x = r(685, 1282), y = r(692, 814);
    src(0xf6fff8, r(.08, .6));
    oval(x, y, r(.6, 2), r(1, 3));
  }
  glow(957, 766, 794, 175, 0xbaffc9, .58);
  water(782, 0x129178, 0x003038, 1022, .36);
  for (int i = 0; i < 91; i++) {
    float x = r(691, 1301);
    src(0xe3ffef, r(.11, .56));
    oval(x, r(781, 812), r(19, 86), r(1, 4));
  }
  for (int j = 0; j < 33; j++) {
    float x = r(0, W);
    if (x > 610 && x < 1230)
      continue;
    float y = r(840, 985), w = r(11, 41);
    src(0x1d6342);
    oval(x, y, w, w * .29f);
    src(0x98ca5e);
    oval(x, y - 3, w, w * .24f);
  }
  bank(940, -.044, 0x90be4c, 0x063d39, 0x23383b, 29);
  for (int j = 0; j < 51; j++) {
    float x = r(0, W);
    if (x > 553 && x < 1621)
      continue;
    jungle(x, r(1051, 1134), r(.52, 2.56));
  }
  for (int i = 0; i < 95; i++) {
    float x = r(0, W), y = r(42, 151);
    if (x > 692 && x < 1201)
      continue;
    src(0x0e3227);
    move(x, 0);
    curve(x - 66, y, x, y + 26, x + 37, 0);
    stroke(r(2, 7));
    tree(x, 39, r(.53, 1.43), 0x012935, 0x196040);
  }
  glow(944, 345, 498, 492, 0xffed95, .33);
  birds(9, 856, 372, 110);
}
void paint(const char *name, void (*draw)(), unsigned seed) {
  rng.seed(seed);
  surface = cairo_image_surface_create_for_data(reinterpret_cast<unsigned char *>(img.data()),
                                                CAIRO_FORMAT_RGB24, W, H, W * 4);
  ctx = cairo_create(surface);
  cairo_set_line_cap(ctx, CAIRO_LINE_CAP_ROUND);
  draw();
  field([](float x, float y) {
    C c = get(x, y);
    float t = sq((x - 970) / 1220) + sq((y - 520) / 857);
    float texture = fb(x * .069f, y * .069f, 4);
    float vignette = .24f * t + .33f * bell((x - 1434) / 706) * bell((y - 197) / 307) +
                     .19f * bell((x - 460) / 399) * bell((y - 500) / 380);
    return mix(c, C(4, 15, 40), sat(vignette)) + C(6, 4, 1) + C(12 * texture + hash(x, y) * 5);
  });
  if (cairo_status(ctx) != CAIRO_STATUS_SUCCESS)
    throw std::runtime_error(cairo_status_to_string(cairo_status(ctx)));
  cairo_destroy(ctx);
  cairo_surface_destroy(surface);
  std::vector<uint8_t> pixels(W * H * 3);
  for (int j = 0; j < W * H; j++)
    for (int k = 0; k < 3; k++)
      pixels[3 * j + k] = img[j] >> (16 - k * 8);
  uint8_t *raw = nullptr;
  size_t count = WebPEncodeRGB(pixels.data(), W, H, 3 * W, 92, &raw);
  std::unique_ptr<uint8_t, decltype(&WebPFree)> bytes(raw, WebPFree);
  if (!count)
    throw std::runtime_error("WebP encoding failed");
  FILE *f = fopen(name, "wb");
  if (!f)
    throw std::runtime_error(name);
  size_t result = fwrite(raw, 1, count, f);
  if (fclose(f) || result != count)
    throw std::runtime_error(name);
  fprintf(stderr, "%s %zu KB\n", name, count / 1024);
}
int main() {
  paint("lagoon.webp", lagoon, 3524);
  paint("lighthouse.webp", lighthouse, 3524);
  paint("reef.webp", reef, 3524);
  paint("venice.webp", venice, 3524);
  paint("waterfall.webp", waterfall, 3524);
}
