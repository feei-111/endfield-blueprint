#pragma once
#include <algorithm>
#include <bitset>
#include <cstdint>
#include <vector>
#include <stdexcept>
namespace ef {
constexpr int MaxSide = 256;
struct Box {
    int x{}, y{}, w{}, h{};
    int right() const { return x + w; }
    int bottom() const { return y + h; }
    int area() const { return w * h; }
    bool contains(Box b) const {
        return b.x >= x && b.y >= y && b.right() <= right() && b.bottom() <= bottom();
    }
    bool hits(Box b) const { return b.x < right() && x < b.right() && b.y < bottom() && y < b.bottom(); }
    Box shift(int dx, int dy) const { return {x + dx, y + dy, w, h}; }
    Box expand(int n) const { return {x - n, y - n, w + 2 * n, h + 2 * n}; }
    Box turn(int q) const {
        Box b = *this;
        for (int i = 0; i < q; i++)
            b = {-b.bottom(), b.x, b.h, b.w};
        return b;
    }
    void include(Box b);
};
using Bits = std::bitset<MaxSide>;
inline Bits mask(int x, int w) {
    return (Bits{}.set() >> (MaxSide - w)) << x;
}
class Plane {
    int width, height;
    std::vector<Bits> rows;

  public:
    Plane(int w, int h);
    bool hit(Box b) const;
    void set(Box b, bool on = true);
    void add(const Plane &p);
    bool at(int x, int y) const { return rows[y][x]; }
    int count() const;
    Box largestFree() const;
};
} // namespace ef
