// Build with c++ -O3 scripts/dreams.cpp $(pkg-config --cflags --libs cairo libwebp) -o "$TMPDIR/dreams"
// Run the binary in client/public/voyage to regenerate these five backgrounds.
#include <algorithm>
#include <cairo.h>
#include <cmath>
#include <cstdio>
#include <initializer_list>
#include <random>
#include <stdexcept>
#include <webp/encode.h>
namespace {
constexpr int W = 1920, H = 1080;
constexpr double pi = 3.14159265;
using C = unsigned;
struct P {
  double x, y;
};
std::mt19937 engine;
double R(double a = 0, double b = 1) { return a + (b - a) * engine() / engine.max(); }
cairo_t *g;
void color(C c, double a = 1) {
  cairo_set_source_rgba(g, (c >> 16) / 255., ((c >> 8) & 255) / 255., (c & 255) / 255., a);
}
void stop(cairo_pattern_t *p, double t, C c, double a = 1) {
  cairo_pattern_add_color_stop_rgba(p, t, (c >> 16) / 255., ((c >> 8) & 255) / 255., (c & 255) / 255., a);
}
void paint(cairo_pattern_t *p) {
  cairo_set_source(g, p);
  cairo_pattern_destroy(p);
}
void grad(double y, double h, C top, C bottom) {
  auto p = cairo_pattern_create_linear(0, y, 0, y + h);
  stop(p, 0, top);
  stop(p, 1, bottom);
  paint(p);
}
void box(double x, double y, double w, double h) {
  cairo_rectangle(g, x, y, w, h);
  cairo_fill(g);
}
void sky(C a, C b, C c, double y) {
  auto p = cairo_pattern_create_linear(0, 0, 0, y);
  stop(p, 0, a);
  stop(p, .59, b);
  stop(p, 1, c);
  paint(p);
  cairo_paint(g);
}
void oval(double x, double y, double w, double h) {
  cairo_save(g);
  cairo_translate(g, x, y);
  cairo_scale(g, w, h);
  cairo_arc(g, 0, 0, 1, 0, 2 * pi);
  cairo_restore(g);
  cairo_fill(g);
}
void glow(double x, double y, double r, C c, double a = 1) {
  auto p = cairo_pattern_create_radial(x, y, 0, x, y, r);
  stop(p, 0, c, a);
  stop(p, .32, c, a * .43);
  stop(p, 1, c, 0);
  paint(p);
  box(x - r, y - r, r * 2, r * 2);
}
void path(std::initializer_list<P> pts) {
  for (auto p : pts)
    cairo_line_to(g, p.x, p.y);
}
void poly(std::initializer_list<P> pts) {
  path(pts);
  cairo_fill(g);
}
void line(std::initializer_list<P> pts, double w, C c, double a = 1) {
  path(pts);
  color(c, a);
  cairo_set_line_width(g, w);
  cairo_stroke(g);
}
void stars(int n, double ymax, C c) {
  for (int i = 0; i < n; ++i) {
    double x = R(0, W), y = R(0, ymax), r = R(.25, 1.65);
    if (i % 17 == 0) {
      glow(x, y, r * 16, c, .8);
      line({{x - r * 4, y}, {x + r * 4, y}}, 1, c);
      line({{x, y - r * 6}, {x, y + r * 6}}, 1, c);
    }
    color(c, R(.36, 1));
    oval(x, y, r, r);
  }
}
void ridge(double y, double amp, double f, C a, C b) {
  double phase = R(0, 12);
  for (double x = 0; x <= W; x += 4) {
    double u = x / f + phase;
    cairo_line_to(g, x,
                  y + amp * (sin(u) + .4 * cos(3.4 * u) + .2 * sin(u * 7) + .08 * sin(u * 15)) + R(-2, 2));
  }
  grad(y - amp, y * .35, a, b);
  poly({{W, H}, {0, H}});
}
void water(int top, C a, C b, C shine) {
  grad(top, H - top, a, b);
  box(0, top, W, H - top);
  for (int i = 0; i < 3300; i++) {
    double x = R(0, W), y = R(top, H), s = (y - top) / (H - top);
    color(shine, R(.02, .36) * (.3 + .7 * exp(-pow((x - 1050) / 350, 2))));
    oval(x, y, R(2, 12 + s * 50), R(.3, 1.1 + 2 * s));
  }
}
void mushroom(double x, double y, double r, double tilt, C c) {
  cairo_save(g);
  cairo_translate(g, x, y);
  cairo_scale(g, r, r);
  cairo_rotate(g, tilt);
  glow(0, .25, 1.85, c, .44);
  grad(0, 1.5, 0xffecac, 0x111931);
  cairo_move_to(g, -.13, 0);
  cairo_curve_to(g, -.06, .54, -.34, 1.17, -.32, 3.3);
  cairo_line_to(g, .35, 3.3);
  cairo_curve_to(g, 0, 1, .24, .65, .14, 0);
  cairo_fill(g);
  color(0x033342, .5);
  oval(0, 0, 1, .24);
  color(0xffefb2);
  oval(0, 0, .99, .205);
  for (double i = -.96; i < 1; i += .043)
    line({{0, .015}, {i, .20 * sqrt(1 - i * i)}}, .013, c, .8);
  grad(-.86, .94, c, 0x081639);
  cairo_move_to(g, -1, 0);
  cairo_curve_to(g, -.48, -1.13, .36, -1.31, 1, 0);
  cairo_curve_to(g, .52, .14, -.39, .11, -1, 0);
  cairo_fill(g);
  for (int i = 0; i < 48; ++i) {
    double a = R(-.92, .92), b = R(-.72, 0), s = R(.009, .065);
    if (b < -.76 + a * a * .93)
      continue;
    glow(a, b, s * 3, c, .6);
    color(0xd2ffe6, .85);
    oval(a, b, s, s * .72);
  }
  glow(0, .15, .59, 0xffffbb, .72);
  cairo_restore(g);
}
void grove() {
  sky(0x080826, 0x105078, 0x63fbdc, 750);
  for (int j = 0; j < 3; j++) {
    for (int i = 0; i < 24; i++) {
      double x = R(-80, 2000), w = R(8, 56), d = R(-190, 190);
      color(j == 0 ? 0x416c8f : 0x061937, .22 + j * .12);
      poly({{x, 890}, {x + d, -20}, {x + d + w, -20}, {x + w * 1.8, 890}});
      for (int k = 0; k < 8; k++) {
        double y = R(40, 600), u = x + d * (890 - y) / 890;
        line({{u + w * .6, y}, {u + R(-150, 150), y - 178}}, R(4, 12), 0x072039, .33);
      }
    }
    glow(950, 660, 690, 0x46fadb, .55);
    for (int i = 0; i < 30; i++)
      mushroom(R(0, W), R(691, 765) + 62 * j, R(34, 60 + j * 23), R(-.3, .3), i % 2 ? 0x26ffdc : 0xa395ff);
    ridge(765 + j * 70, 32, 150, 0x155672, 0x061127);
  }
  mushroom(165, 482, 290, .29, 0x9674ff);
  mushroom(1845, 479, 364, -.22, 0x13ffdd);
  mushroom(1109, 624, 158, .23, 0x5ffff7);
  mushroom(854, 766, 84, -.13, 0xff78bc);
  ridge(940, 29, 210, 0x123b48, 0x050c24);
  for (int i = 0; i < 1200; i++) {
    double x = R(0, W), y = R(953, H), q = R(6, 114);
    if (x > 550 && x < 1590)
      q *= .2;
    color(i % 2 ? 0x0c7475 : 0x050d24, R(.4, 1));
    poly({{x - 6, y}, {x + R(-65, 65), y - q}, {x + 4, y}});
  }
  for (int i = 0; i < 150; i++) {
    double x = R(0, W), y = R(320, H), r = R(1, 4);
    glow(x, y, 8 * r, 0xffde54, .55);
    color(0xfeffac);
    oval(x, y, r, r);
  }
}
void shard(double x, double y, double h, double angle, bool blue) {
  cairo_save(g);
  cairo_translate(g, x, y);
  cairo_rotate(g, angle);
  cairo_scale(g, h, h);
  C light = blue ? 0x76ffff : 0xffbcec, mid = blue ? 0x3b9cf7 : 0xf546c1;
  glow(0, -.72, .76, mid, .44);
  P tip = {.035, -1}, a = {-.145, -.73}, b = {.013, -.62}, c = {.16, -.76}, d = {-.126, 0}, e = {.014, 0},
    f = {.17, 0};
  grad(-.72, .75, mid, 0x190d4c);
  poly({a, b, e, d});
  grad(-.69, .78, light, 0x541da1);
  poly({b, c, f, e});
  color(light);
  poly({tip, b, a});
  color(mid);
  poly({tip, b, c});
  color(0xffffff, .32);
  poly({a, b, d});
  color(0x321879, .48);
  poly({b, c, e});
  line({a, tip, c, b, a, d}, .004, 0xffffff, .85);
  line({tip, b, e}, .004, light, .75);
  glow(.035, -1, .19, light);
  cairo_restore(g);
}
void cavern() {
  sky(0x0e0732, 0x2b187d, 0xf3a0fb, 750);
  for (int i = 0; i < 120; i++) {
    double x = R(0, W), s = R(60, 200), h = R(80, 340) + pow(abs(x - 960) / 960., 3) * 385;
    grad(0, h, 0x0f0726, 0x49227f);
    poly({{x - s, -1}, {x + s, -1}, {x + R(-80, 80), h}});
  }
  glow(1010, 672, 448, 0x68daff, .88);
  for (int i = 0; i < 66; i++)
    shard(R(0, W), 775, R(50, 223), R(-.4, .4), i % 4 == 0);
  water(765, 0x6933ad, 0x11143a, 0xffcdff);
  for (double x : {90., 505., 1210., 1750.}) {
    double h = x == 1210 ? 352 : 655;
    shard(x, 841, h, x > 960 ? -.27 : .27, x > 900);
    for (int i = 0; i < 7; i++)
      shard(x + R(-115, 115), 865, h * R(.19, .69), R(-.69, .69), i % 3 == 0);
  }
  ridge(922, 25, 150, 0x341f72, 0x080523);
  stars(440, 920, 0xe2faff);
  for (int i = 0; i < 40; i++)
    shard(R() < .5 ? R(0, 343) : R(1666, W), 1120, R(86, 345), R(-.64, .64), i % 2);
}
void mars() {
  sky(0x0c0d30, 0x993755, 0xffac60, 735);
  stars(840, 530, 0xffd7be);
  glow(1020, 458, 475, 0xff7a5d, .6);
  grad(281, 364, 0xffedbf, 0xe16a53);
  oval(1020, 463, 182, 182);
  cairo_save(g);
  cairo_arc(g, 1020, 463, 182, 0, 2 * pi);
  cairo_clip(g);
  for (int i = 0; i < 350; i++) {
    double x = R(850, 1180), y = R(284, 650), r = R(2, 35);
    color(0xa33139, .11);
    oval(x, y, r, r * .53);
  }
  cairo_restore(g);
  color(0x562043);
  oval(1084, 427, 157, 157);
  glow(1111, 678, 600, 0xff8a52, .62);
  for (int i = 0; i < 4; i++)
    ridge(620 + i * 61, 62, 156, 0x933746 - i * 0x140404, 0x210929);
  water(807, 0xb34236, 0x41172b, 0xfb9e4a);
  for (int i = 0; i < 3; i++) {
    double x = 840 + i * 207, y = 804, r = i == 1 ? 142 : 85;
    grad(y - r, r, 0xcfedfd, 0x182344);
    oval(x, y, r, r);
    color(0x522038);
    box(x - r, y, 2 * r, r);
    for (int k = -4; k <= 4; k++) {
      cairo_save(g);
      cairo_translate(g, x, y);
      cairo_scale(g, (abs(k) + .35) * .22, 1);
      cairo_arc(g, 0, 0, r, k < 0 ? pi : 1.5 * pi, k < 0 ? 1.5 * pi : 2 * pi);
      cairo_restore(g);
      color(0x241837);
      cairo_set_line_width(g, 4);
      cairo_stroke(g);
    }
    color(0x201531);
    box(x - r - 6, y - 36, 2 * r + 12, 43);
    for (double j = x - r; j < x + r; j += 18) {
      color(0xffda99);
      box(j, y - 23, 12, 7);
      glow(j, y - 23, 29, 0xff7822, .55);
    }
  }
  for (double x : {721., 1355.}) {
    color(0x201332);
    box(x, 547, 5, 277);
    box(x - 15, 611, 34, 96);
    for (int j = 0; j < 4; j++)
      line({{x - 25, 610. + j * 14}, {x + 30, 610. + j * 14}}, 4, 0x2b1731);
    glow(x + 2, 547, 21, 0xff4930);
    color(0xffd098);
    oval(x, 547, 4, 4);
  }
  ridge(839, 17, 300, 0xba4833, 0x33152b);
  for (int i = 0; i < 390; i++) {
    double x = R(0, W), y = R(913, H), r = R(2, 22) * pow((y - 900) / 151, 1.5);
    color(0x150c21, .77);
    oval(x + r, y, r * 2.6, r * .26);
    color(0xf7683e);
    poly({{x - r, y}, {x - .3 * r, y - r * .75}, {x + r * .6, y - r * .7}, {x + r, y}});
    color(0x431730);
    poly({{x - r * .44, y}, {x + r * .6, y - r * .7}, {x + r, y}});
  }
}
void valley() {
  sky(0x24143f, 0xc35358, 0xffca75, 625);
  glow(1140, 515, 610, 0xffc174);
  color(0xffedb3);
  oval(1140, 515, 87, 87);
  for (int i = 0; i < 175; i++) {
    double x = R(0, W), y = R(110, 637);
    color(0xffdaa3, R(.02, .1));
    oval(x, y, R(44, 340), R(2, 12));
  }
  for (int i = 0; i < 5; i++)
    ridge(611 + 65 * i, 36, 166, 0xcc6955 - i * 0x220f06, 0xee8961);
  for (int j = 0; j < 3; j++) {
    for (int i = 0; i < 38; i++) {
      double x = R(0, W), y = 820 + 98 * j, h = R(75, 212) * (1 + .42 * j);
      if (x > 1240 && x < 1600)
        h *= .45;
      double w = h * .26, u = x + R(-.28, .28) * w, v = y - h;
      grad(v, h, 0xf7a661 - j * 0x211711, 0x923d50 - j * 0x200e09);
      poly({{x - w * 1.6, y}, {u - w * .24, v}, {u + w * .25, v}, {x + 1.75 * w, y}});
      color(0x3a193e, .5);
      poly({{x - w * 1.6, y}, {u - w * .24, v}, {u + w * .12, v}, {x + w * .5, y}});
      for (int k = 0; k < 5; k++) {
        double a = R(-.99, .99);
        line({{u + a * w * .21, v}, {x + a * w * 1.55, y}}, R(.6, 4), 0xffb061, .22);
      }
      color(0x572343 - j * 0x150703);
      poly({{u - w * .44, v + 3},
            {u - w * .18, v - w * .42},
            {u + w * .17, v - w * .48},
            {u + w * .39, v},
            {u + w * .18, v + 6}});
      for (int k = 0; k < 4; k++) {
        double a = x + R(-w * .34, w * .34), b = v + h * R(.56, .88);
        color(0x291637);
        box(a, b, 6, 9);
        if (R() < .35) {
          glow(a, b, 22, 0xff9b32, .9);
          color(0xffdf75);
          box(a, b, 5, 7);
        }
      }
    }
    ridge(808 + 90 * j, 26, 170, 0x853648 - j * 0x2d1011, 0x251431);
  }
  for (int i = 0; i < 26; i++) {
    double x = R(30, 1890), y = R(222, 598), r = R(6, 29);
    if (i == 25) {
      x = 872;
      y = 395;
      r = 81;
    }
    if (i == 24) {
      x = 1709;
      y = 545;
      r = 106;
    }
    color(0x481831);
    box(x - r * .13, y + r * 1.27, r * .26, r * .23);
    line({{x - r * .51, y + r * .76}, {x, y + r * 1.46}, {x + r * .51, y + r * .76}}, 1.2, 0x562439);
    for (int k = 6; k >= 1; k--) {
      double w = k * r / 6;
      grad(y - r, 2 * r, k % 2 ? 0xffc269 : 0xe35331, k % 2 ? 0xa83742 : 0x461632);
      cairo_move_to(g, x, y - r);
      cairo_curve_to(g, x + w * 1.47, y - r, x + w * 1.18, y + r * .31, x + w * .22, y + r);
      cairo_line_to(g, x - w * .22, y + r);
      cairo_curve_to(g, x - w * 1.18, y + r * .31, x - w * 1.47, y - r, x, y - r);
      cairo_fill(g);
    }
    glow(x, y + r * .9, r * .47, 0xffb52f, .99);
  }
}
void arcade() {
  sky(0x070522, 0x41116c, 0xf82d87, 796);
  stars(1500, 669, 0xffc9ff);
  glow(998, 534, 594, 0xff407d, .88);
  cairo_save(g);
  cairo_arc(g, 998, 534, 276, 0, 2 * pi);
  cairo_clip(g);
  grad(258, 499, 0xfff39a, 0xff265c);
  box(694, 240, 609, 235);
  for (int i = 0; i < 12; i++)
    box(694, 478 + i * 30, 609, 28 - i * 2);
  cairo_restore(g);
  for (int j = 0; j < 3; j++)
    ridge(699 + j * 34, 49, 119, 0x902198 - j * 0x310832, 0x230740);
  water(782, 0x2b0949, 0x090928, 0x390b64);
  for (int i = -26; i <= 26; i++)
    line({{990. + i * 42, 782}, {990. + i * 277, H}}, 2, 0xef38be, .65);
  for (double y = 785; y < H; y += (y - 782) * .27)
    line({{0, y}, {W, y}}, 2, 0xff339d, .93);
  for (int side : {-1, 1}) {
    P prev[33]{};
    for (int j = 0; j < 12; j++)
      for (int i = 0; i < 33; i++) {
        double x = 990. + side * (80 + j * 33 + i * 38.),
               y = 779 + j * 9 - (42 + 115 * sin(i * .48 + j * .25) + 120 + R(0, 110)) * i / 30.;
        P q = {x, y};
        if (i && j) {
          color(0x10092e);
          poly({prev[i - 1], prev[i], q});
          line({prev[i - 1], prev[i], q, prev[i - 1]}, 1.6, 0x14d8ff, .85);
        }
        prev[i] = q;
      }
  }
  glow(990, 782, 210, 0xff56cf, .55);
}
void render(const char *file, void (*draw)(), unsigned seed) {
  engine.seed(seed);
  auto s = cairo_image_surface_create(CAIRO_FORMAT_ARGB32, W, H);
  g = cairo_create(s);
  draw();
  if (cairo_status(g) != CAIRO_STATUS_SUCCESS)
    throw std::runtime_error("Cairo drawing failed");
  cairo_destroy(g);
  cairo_surface_flush(s);
  auto data = cairo_image_surface_get_data(s);
  for (int i = 0; i < W * H; i++) {
    int d = R(-6, 6);
    for (int k = 0; k < 3; k++) {
      auto &v = data[i * 4 + k];
      v = std::clamp(v + d, 0, 255);
    }
  }
  uint8_t *bytes = nullptr;
  size_t n = WebPEncodeBGRA(data, W, H, W * 4, 88, &bytes);
  auto f = fopen(file, "wb");
  if (!n || !f || fwrite(bytes, 1, n, f) != n || fclose(f))
    throw std::runtime_error("Unable to write WebP");
  WebPFree(bytes);
  cairo_surface_destroy(s);
}
} // namespace
int main() {
  render("mushroom.webp", grove, 4);
  render("cappadocia.webp", valley, 72);
  render("mars.webp", mars, 55);
  render("crystal.webp", cavern, 9);
  render("arcade.webp", arcade, 90);
}
