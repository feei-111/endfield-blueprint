#include "grid.hpp"
#include <random>
using namespace ef;
int main() {
    Plane p(80, 80);
    p.set({62, 0, 5, 80});
    if (p.count() != 400 || p.largestFree().area() != 62 * 80 || !p.hit({79, 0, 2, 1}))
        return 1;
    p.set({62, 0, 5, 80}, false);
    if (p.count() != 0 || p.largestFree().area() != 6400)
        return 2;
    bool expected[80][80]{};
    std::mt19937 gen(42);
    for (int i = 0; i < 5000; i++) {
        Box b{int(gen() % 80), int(gen() % 80), 1 + int(gen() % 16), 1 + int(gen() % 16)};
        bool hit = b.right() > 80 || b.bottom() > 80, on = gen() % 2;
        for (int y = b.y; y < std::min(80, b.bottom()); y++)
            for (int x = b.x; x < std::min(80, b.right()); x++) {
                hit |= expected[y][x];
                expected[y][x] = on;
            }
        if (p.hit(b) != hit)
            return 3;
        p.set(b, on);
    }
    for (int y = 0; y < 80; y++)
        for (int x = 0; x < 80; x++)
            if (expected[y][x] != p.at(x, y))
                return 4;
    return 0;
}
