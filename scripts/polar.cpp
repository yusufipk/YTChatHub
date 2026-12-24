// Regenerate the countdown art in client/public/polar with a C++17 compiler,
// GLM, libwebp and optional OpenMP from the repository root.
// c++ -std=c++17 -O3 -fopenmp scripts/polar.cpp -lwebp -o "$TMPDIR/polar"
// (cd client/public/polar && "$TMPDIR/polar")
#include <cstdio>
#include <functional>
#include <glm/glm.hpp>
#include <glm/gtc/constants.hpp>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>
#include <webp/encode.h>
using namespace glm;
using namespace std;
using C = vec3;
const float Pi = glm::pi<float>();
float sat(float x) { return glm::clamp(x, 0.f, 1.f); }
C rgb(int hex) { return C((hex >> 16) & 255, (hex >> 8) & 255, hex & 255); }
float sq(float a) { return a * a; }
float bump(float x, float y) { return expf(-x * x - y * y); }
float h2(int x, int y) {
  unsigned h = uint32_t(x) * 0x8da6b343u + uint32_t(y) * 0xd8163841u;
  h = (h ^ (h >> 16)) * 0x7feb352du;
  h = (h ^ (h >> 15)) * 0x846ca68bu;
  return ((h ^ (h >> 16)) & 65535) / 65535.f;
}
float noise(float x, float y) {
  int ix = floorf(x), iy = floorf(y);
  x -= ix;
  y -= iy;
  x = x * x * (3 - 2 * x);
  y = y * y * (3 - 2 * y);
  return mix(mix(h2(ix, iy), h2(ix + 1, iy), x), mix(h2(ix, iy + 1), h2(ix + 1, iy + 1), x), y);
}
struct Pix {
  C col = C(0);
  float a = 0;
  void paint(C v, float f = 1) {
    col = mix(col, v, f);
    a = mix(a, 1.f, f);
  }
};
using Shader = function<void(Pix &, float, float)>;
void render(string name, int w, int h, int scale, Shader shade, int aa = 2, int quality = 94) {
  int W = w * scale, H = h * scale;
  vector<uint8_t> pixels(W * H * 4);
#pragma omp parallel for schedule(dynamic, 8)
  for (int j = 0; j < H; j++)
    for (int i = 0; i < W; i++) {
      C col(0);
      float alpha = 0;
      for (int v = 0; v < aa; v++)
        for (int u = 0; u < aa; u++) {
          Pix p;
          shade(p, (i + (u + .5f) / aa) / scale, (j + (v + .5f) / aa) / scale);
          col += p.col;
          alpha += p.a;
        }
      int k = (j * W + i) * 4;
      for (int c = 0; c < 3; c++)
        pixels[k + c] = uint8_t(glm::clamp(col[c] / glm::max(alpha, 1.e-5f) + .5f, 0.f, 255.f));
      pixels[k + 3] = roundf(255 * alpha / (aa * aa));
    }
  uint8_t *dst = nullptr;
  size_t len = WebPEncodeRGBA(pixels.data(), W, H, W * 4, quality, &dst);
  if (!len)
    throw runtime_error("Cannot encode " + name);
  unique_ptr<uint8_t, decltype(&WebPFree)> image(dst, WebPFree);
  FILE *f = fopen((name + ".webp").c_str(), "wb");
  if (!f)
    throw runtime_error("Cannot open " + name);
  size_t written = fwrite(dst, 1, len, f);
  if (fclose(f) != 0 || written != len)
    throw runtime_error("Cannot write " + name);
  fprintf(stderr, "%s %zu KB\n", name.c_str(), len / 1024);
}
const C coal = rgb(0x22243c), cream = rgb(0xfff4d9), wool = rgb(0xf53114), sun = rgb(0xff9718);
float fleece(float x, float y) {
  return (noise(x * 1.5f, y * .7f) - .5f) * 1.5f + (noise(x * .6f, y * .28f) - .5f) * .55f;
}
// Cool sky bounce, aurora rim light, and a warm key on the fabric.
C light(C base, C n, float grain, float gloss = .1f) {
  const C key = normalize(C(-.5f, -.8f, .86f)), fill = normalize(C(.65f, .55f, .4f));
  float l = sat(dot(n, key)), k = sat(dot(n, fill)), f = 1.f - sat(n.z);
  C value = base * (C(.26f, .27f, .40f) + l * C(.84f, .77f, .65f) + k * C(.24f, .35f, .52f));
  float rim = sq(f) * (.55f + .42f * n.y * -1);
  value += C(28, 69, 112) * sat(-n.y * .9f - n.x * .42f) * (.3f + .7f * f);
  value += C(59, 191, 197) * powf(sat(dot(n, normalize(C(-.74f, -.75f, -.27f)))), 4.f);
  value += C(153, 114, 212) * powf(sat(dot(n, normalize(C(.96f, -.4f, -.19f)))), 5.f);
  value += C(93, 167, 238) * sq(sat(n.y)) * .55f;
  value += C(161, 252, 255) * rim;
  value += C(245, 245, 242) * powf(sat(dot(n, normalize(key + C(0, 0, 1)))), 20.f) * gloss;
  if (base.r > 230)
    value = mix(value, value * C(1.05f, .61f, .32f) + base * .22f, 1 - smoothstep(100.f, 212.f, base.b));
  return value * (1 + grain * .042f) + C(grain * 5);
}
// Orthographic ellipsoid in screen space. Positive z points at the camera.
template <class Paint>
void shape(Pix &px, float x, float y, float cx, float cy, float w, float h, Paint paint, float angle = 0,
           float taper = 0, float power = 2, float fluff = 0) {
  float rad = angle * Pi / 180, co = cosf(rad), si = sinf(rad);
  float u = ((x - cx) * co + (y - cy) * si) / w, v = ((y - cy) * co - (x - cx) * si) / h;
  if (fabsf(v) > 1.03f)
    return;
  u /= 1.f + taper * v;
  if (fabsf(u) > 1.04f)
    return;
  float g = fleece(x, y);
  float dist = 1 - powf(fabsf(u), power) - powf(fabsf(v), power) + g * fluff;
  if (dist <= 0)
    return;
  float z = sqrtf(dist);
  float gx = copysignf(powf(fabsf(u), power - 1), u) / (1 + taper * v);
  float gy = (copysignf(powf(fabsf(v), power - 1), v) - gx * taper * u) * w / h;
  gy *= .28f + .72f * glm::min(1.f, h / w);
  auto n = normalize(C(gx * co - gy * si, gx * si + gy * co, z));
  px.paint(paint(u * w, v * h, z, n, g));
}
auto solid(C color, float gloss = .08f) {
  return [=](float, float, float, C n, float g) { return light(color, n, g, gloss); };
}
// Rotate the face markings over the curved head and project the beak at a slightly larger radius.
void head(Pix &p, float x, float y, float yaw) {
  float s = sinf(yaw), c = cosf(yaw);
  for (int a : {-1, 1}) {
    shape(p, x, y, 100 + 7 * s + a * 4, 21 + 2.8 * a, 6, a > 0 ? 16 : 18, solid(coal), a > 0 ? 47 : 31, .3f,
          2, .02f);
  }
  shape(
      p, x, y, 100, 73, 64, 58,
      [&](float u, float v, float z, C n, float g) {
        float X = abs(u * c - z * 64 * s), Y = v;
        float white = sat((1 - sq((X - 19) / 29) - sq((Y - 13) / 36) + g * .012f) * 22);
        white = glm::max(white, sat((1 - sq(X / 42) - sq((Y - 21) / 30) + g * .015f) * 24));
        C base = mix(coal, cream, white);
        float blush = bump((X - 34) / 11, (Y - 19) / 7);
        base = mix(base, C(255, 124, 100), blush * .46f);
        base *= 1 - .32f * bump((X - 20) / 8, (Y - 6) / 9) - .48f * bump(X / 13, (Y - 24) / 7);
        return light(base, n, g) * mix(1.f, .45f, smoothstep(35.f, 54.f, Y));
      },
      0, .09f, 2.36f, .009f);
  float bx = 100 + 65 * s;
  shape(p, x, y, bx, 94, 13 * c, 7, solid(rgb(0xff7819), .03f), 0, -.44f);
  shape(p, x, y, bx, 92, 15 * c, 6, solid(rgb(0x3a0e0e), 0), 0, -.27f);
  shape(p, x, y, bx, 89, 16 * c, 7, solid(sun, .16f), 0, .3f);
}
void torso(Pix &p, float x, float y) {
  shape(
      p, x, y, 100, 164, 67, 62,
      [](float u, float v, float, C n, float g) {
        float w = sat((1 - sq((u + 3) / 51) - sq((v - 9) / 56) + g * .015f) * 27);
        C color = mix(coal, cream, w);
        float shadow = smoothstep(-30.f, 10.f, v + .004f * sq(u));
        float scarf = bump((u - 27) / 12, (v - 5) / 30);
        return light(color, n, g) * (.58f + .42f * shadow) * (1 - .4f * scarf);
      },
      0, .14f, 2.3f, .009f);
}
C knit(C n, float g, float u, float v, int axis) {
  float a = axis == 1 ? u : v, b = axis == 1 ? v : u;
  float rib = sinf(a * 2.f + abs(sinf(b * 1.2f)));
  float stitch = cosf(b * 2.4f + .45f * sinf(a * 3.f));
  auto color = wool;
  if (axis == 1 && ((v > 13 && v < 18) || (v > 21 && v < 23)))
    color = rgb(0xffcb72);
  if (axis == 0 && v > 4 && v < 6)
    color = rgb(0xffb24b);
  return light(color, n, g, .04f) * (1 + .095f * rib + .04f * stitch);
}
void scarf(Pix &p, float x, float y) {
  y += .0022f * sq(x - 100) - 3;
  shape(
      p, x, y, 100, 125, 61, 15,
      [](float u, float v, float, C n, float g) { return knit(n, g, u, v + .001f * sq(u), 0); }, -5, 0,
      2.55f, .035f);
  shape(
      p, x, y, 100, 116, 62, 12,
      [](float u, float v, float, C n, float g) { return knit(n, g, u, v + .0018f * sq(u), 0); }, 3, 0,
      2.5f, .045f);
  shape(
      p, x, y, 132, 123, 14, 13, [](float u, float v, float, C n, float g) { return knit(n, g, u, v, 0); },
      17, 0, 2.3f, .04f);
}
void tail(Pix &p, float x, float y) {
  for (int i = 0; i < 6; i++)
    shape(p, x, y, 5 + i * 3.75f, 61, 1.7, 4, solid(wool), -5, 0, 2, .04f);
  shape(
      p, x, y, 14, 30, 11, 30, [](float u, float v, float, C n, float g) { return knit(n, g, u, v, 1); }, 0,
      .015, 6, .03f);
}
void arm(Pix &p, float x, float y) {
  shape(
      p, x, y, 40, 160, 17, 43,
      [](float, float v, float, C n, float g) {
        // The shoulder disappears into the scarf, away from the bright rim.
        return mix(coal, light(rgb(0x28293e), n, g), smoothstep(-45.f, -7.f, v));
      },
      18, -.29, 2.12, .015);
}
void foot(Pix &p, float x, float y) {
  shape(
      p, x, y, 70, 224, 27, 12,
      [&](float u, float v, float, C n, float g) {
        C col = sun * (.7f + .3f * smoothstep(-9.f, 1.f, v));
        col *= 1 - .24f * bump((u + 10) / 1.2f, (v - 8) / 4) - .18f * bump((u - 3) / 1.2f, (v - 8) / 4);
        return light(col, n, g, .11f);
      },
      -6, -.22, 2.6);
}
void phones(Pix &p, float x, float y) {
  auto blue = rgb(0x286496);
  for (int a : {-1, 1}) {
    float cx = 100 + 63 * a;
    shape(p, x, y, cx, 74, 13, 22, solid(coal), a * -4, 0, 2.6);
    shape(p, x, y, cx + 5 * a, 74, 10, 19, solid(blue, .22f), a * -4, 0, 2.6);
    shape(p, x, y, cx + 9 * a, 74, 6, 14, solid(rgb(0xff7135), .26f));
    shape(p, x, y, cx + 10 * a, 74, 5, 10, solid(rgb(0x29324f), .22f));
  }
}
void character() {
  // One strip so the browser can step through yaw with an integer horizontal offset.
  render("head", 160 * 15, 136, 3, [](Pix &p, float x, float y) {
    int i = int(x / 160);
    head(p, 20 + fmodf(x, 160), y, (i - 7) * .056f);
  });
  render("torso", 200, 250, 3, torso);
  render("scarf", 200, 250, 3, scarf);
  render("tail", 28, 66, 3, tail);
  render("foot", 200, 250, 3, foot);
  render("arm", 200, 250, 3, arm);
  render("phones", 200, 250, 3, phones);
}

const float horizon = 774;
float fractal(float x, float y, int depth = 6) {
  float sum = 0, amplitude = .55f;
  for (int i = 0; i < depth; i++) {
    sum += amplitude * (noise(x, y) - .5f);
    float u = 1.67f * x - 1.23f * y;
    y = 1.23f * x + 1.67f * y;
    x = u;
    amplitude *= .52f;
  }
  return sum;
}
C curtain(float x, float y) {
  C color(0);
  for (int i = 0; i < 3; i++) {
    float u = x + .25f * (950 - x) * (y / 1080.f) + i * 257;
    float band = 380 + 201 * cosf(u * .0036f + .7f) + 57 * cosf(u * .0097f + 1.6f);
    float displacement = fractal(u * .005f, i + 5.3f) * 86;
    float bottom = band + displacement - 105 * i;
    float rays = .7f + fractal(u * .036f, 23.f * i) * .7f;
    float amt =
        rays * (.5f + noise(u * .009f, i * 83)) * (.76f + .24f * cosf(u * .016f + displacement * .03f));
    float d = (y - bottom) / 190;
    float lower = expf(-abs(d) * 2.1f) * sat(.98f - 3 * d);
    float higher = expf(-abs(d + .4f) * 1.25f) * sat(.6f - d * 4);
    C glint = mix(C(12, 226, 162), C(12, 118, 142), sat(-d * 1.7f));
    C top = C(48, 28, 107);
    color += amt * (glint * lower + top * higher * .6f) * (1.f - .3f * i);
  }
  return color;
}
void sky(Pix &p, float x, float y) {
  float fade = powf(sat(y / horizon), 2.2f);
  float cloud = fractal(x * .005f, y * .016f);
  C col = mix(C(6, 13, 42), C(28, 128, 176), fade);
  col += C(10, 37, 65) * (cloud + .3f) * fade;
  col += C(111, 55, 80) * bump((x - 580) / 550, (y - horizon) / 135);
  col += C(20, 115, 120) * bump((x - 1450) / 460, (y - horizon + 50) / 150);
  float stars = 0;
  for (float s : {17.f, 45.f, 114.f}) {
    int a = floorf(x / s), b = floorf(y / s);
    float power = powf(h2(a + 53, b), 3.f);
    float cx = (a + .1f + .8f * h2(a, b + 58)) * s, cy = (b + .1f + .8f * h2(a, b + 15)) * s;
    float dx = x - cx, dy = y - cy;
    float size = .3f + s * .008f;
    stars += power * (expf(-(sq(dx) + sq(dy)) / sq(size)) + .15f * bump(dx / (size * 3), dy / (size * 3)));
    if (s > 100 && power > .6f)
      stars += .4f * (bump(dx * .24f, dy * 2) + bump(dx * 2, dy * .24f));
  }
  col += C(196, 219, 236) * stars * (1 - fade);
  p.paint(col + (h2(int(x * 2), int(y * 2)) - .5f) * 3.f);
}
float terrain(float x, float z, int layer) {
  float u = x + layer * 1450;
  float ridge = 220 + 110 * cosf(u * .005f) + 87 * sinf(u * .022f);
  float distance = abs(z + ridge * .3f - 65.f * noise(u * .0035f, layer + 7));
  float bulk = 1.f - .5f * layer;
  float falloff = 1 - .59f * expf(-sq((x - 900) / 540));
  float base = (ridge * .61f + 112.f) * bulk * falloff - distance * .98f;
  float detail = fractal(u * .006f + 47, z * .009f) * 94.f - abs(fractal(u * .003f, z * .004f, 7)) * 240.f;
  return base + detail * bulk;
}
void mountain(Pix &p, float x, float height, float z, int layer) {
  float r = 0.6f;
  float dx = (terrain(x + r, z, layer) - height) / r, dz = (terrain(x, z + r, layer) - height) / r;
  C normal = normalize(C(-dx, 1, -dz));
  C source = normalize(C(1, .5f, -.22f));
  float shade = sat(dot(normal, source));
  float snow = smoothstep(.36f, .69f, normal.y + .28f * fractal(x * .06f, z * .06f) + height * .0008f);
  C dark = rgb(0x0b1746) + C(12, 42, 62) * shade;
  C ice = rgb(0x243d6f) + C(72, 148, 132) * sq(shade);
  C col = mix(dark, ice, snow);
  float air = layer == 0 ? .36f : .08f;
  col = mix(col, rgb(0x30529d), air);
  col += C(28, 68, 110) * (1 - smoothstep(0.f, 170.f, height)) * (layer == 0 ? 1.f : .16f);
  col += C(17, 25, 63) * sat((890 - x) / 480) * sat(1 - layer * .88f);
  if (layer == 1)
    col = col * C(.54f, .67f, .79f) + C(0, 3, 14);
  p.paint(col);
}
// Paint the highest projected ridges from the shoreline back, then reflect them below the horizon.
void landscape() {
  render("sky", 1920, 1080, 1, sky, 2, 90);
  render(
      "aurora", 1920, 835, 1,
      [](Pix &p, float x, float y) { p.paint(curtain(x, y) * smoothstep(0.f, 80.f, 835 - y)); }, 1, 95);
  constexpr int width = 1920, height = 1080;
  vector<Pix> surface(width * height);
#pragma omp parallel for schedule(dynamic, 8)
  for (int i = 0; i < width; i++) {
    for (int layer : {0, 1}) {
      float top = 0;
      for (int k = 340; k >= -295; k--) {
        float z = k;
        float h = terrain(i, z, layer);
        while (h >= top && top <= horizon) {
          mountain(surface[(int(horizon) - int(top)) * width + i], i, h, z, layer);
          top++;
        }
      }
    }
  }
  render(
      "fjord", width, 720, 1,
      [&](Pix &p, float x, float v) {
        float y = v + 360;
        float coast = 0;
        if (abs(y - horizon) < 150) {
          for (int i = -2; i <= 2; i++) {
            int a = int(x / 5) + i;
            float lx = a * 5 + 2 * h2(a, 12);
            float scattered = noise(lx / 31, 66);
            float town = smoothstep(.42f, .71f, scattered) * (1 - smoothstep(40.f, 168.f, abs(lx - 520))) +
                         smoothstep(.56f, .88f, scattered) * .44f;
            float ly = horizon - 2 - 9 * sq(h2(a, 53));
            if (y < horizon) {
              coast += town * (bump((x - lx) * 1.2f, (y - ly) * 1.6f) +
                               .112f * bump((x - lx) * .22f, (y - ly) * .21f));
            } else {
              coast +=
                  town * bump((x - lx) * .26f, (y - horizon) * .023f) * sq(noise(x * .2f, y * 1.4f)) * .31f;
            }
          }
        }
        C lights = C(255, 144, 47) * coast * 1.8f;
        if (y < horizon) {
          p = surface[int(y) * width + int(x)];
          p.col += lights * p.a;
          return;
        }
        float d = y - horizon;
        float n = fractal(x * .029f, y * .86f), b = fractal(x * .004f, y * .29f);
        float cy = horizon - d * 1.24f + n * d;
        auto q = surface[int(glm::clamp(cy, 0.f, horizon)) * width + int(x)];
        if (q.a == 0)
          sky(q, x, cy);
        C lake = mix(q.col * 1.12f, rgb(0x1b3b6e), sat(.38f + d / 280));
        lake += C(36, 127, 148) * (bump((x - 1240) / 400, (d - 50) / 170) * (.35f + n * .2f + b));
        lake += C(26, 83, 121) * (n + .2f * b);
        lake += C(242, 159, 119) * bump((x - 579) / 275, d / 140) * sat(b + n - .04f);
        float surf = y - 902 - 22 * cosf(x * .0046f) - 26 * fractal(x * .003f, 81) - 6 * sinf(x * .016f);
        float depth = surf / 210;
        if (surf < 0) {
          p.paint(lake + lights);
          return;
        }
        C ice = mix(C(144, 212, 255), C(34, 77, 153),
                    sat(.26f + .64f * depth - .28f * fractal(x * .004f, y * .016f)));
        ice += C(24, 42, 65) * bump((x - 1260) / 300, (y - 966) / 76);
        ice += C(35, 57, 78) * (fractal(x * .01f, y * .08f) + .27f * n);
        ice += C(36, 59, 62) * expf(-surf * .1f);
        ice += C(115, 134, 152) * powf(h2(x * 2, y * 2), 56.f);
        p.paint(ice);
      },
      2, 90);
}
int main() {
  character();
  landscape();
}
