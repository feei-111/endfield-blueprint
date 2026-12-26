#include "grid.hpp"
#include <utility>
namespace ef {
void Box::include(Box b) {
    if (!w) {
        *this = b;
        return;
    }
    int r = std::max(right(), b.right()), t = std::max(bottom(), b.bottom());
    x = std::min(x, b.x);
    y = std::min(y, b.y);
    w = r - x;
    h = t - y;
}
Plane::Plane(int w, int h) : width(w), height(h) {
    if (w <= 0 || w > MaxSide || h <= 0 || h > MaxSide)
        throw std::runtime_error("invalid plane size");
    rows.resize(h);
}
bool Plane::hit(Box b) const {
    if (!Box{0, 0, width, height}.contains(b))
        return true;
    Bits m = mask(b.x, b.w);
    for (int y = b.y; y < b.bottom(); y++)
        if ((rows[y] & m).any())
            return true;
    return false;
}
void Plane::set(Box b, bool on) {
    int x = std::max(0, b.x), end = std::min(width, b.right());
    if (x >= end)
        return;
    Bits m = mask(x, end - x);
    for (int y = std::max(0, b.y); y < std::min(height, b.bottom()); y++) {
        if (on)
            rows[y] |= m;
        else
            rows[y] &= ~m;
    }
}
void Plane::add(const Plane &p) {
    if (width != p.width || height != p.height)
        throw std::logic_error("plane mismatch");
    for (int y = 0; y < height; y++)
        rows[y] |= p.rows[y];
}
int Plane::count() const {
    int n = 0;
    for (const auto &row : rows)
        n += static_cast<int>(row.count());
    return n;
}
// Largest axis-aligned free rectangle, one monotone histogram stack per row.
Box Plane::largestFree() const {
    Box best;
    std::vector<int> h(width + 1);
    std::vector<std::pair<int, int>> stack;
    for (int y = 0; y < height; y++) {
        stack.clear();
        for (int x = 0; x <= width; x++) {
            if (x < width)
                h[x] = at(x, y) ? 0 : h[x] + 1;
            int left = x;
            while (!stack.empty() && stack.back().second > h[x]) {
                auto [a, v] = stack.back();
                stack.pop_back();
                left = a;
                if ((x - a) * v > best.area())
                    best = {a, y - v + 1, x - a, v};
            }
            if (h[x] && (stack.empty() || stack.back().second < h[x]))
                stack.emplace_back(left, h[x]);
        }
    }
    return best;
}
} // namespace ef
