#include "capacity.hpp"
#include <iostream>
using namespace ef;
void expect(bool ok, const char *msg) {
    if (!ok)
        throw std::runtime_error(msg);
}
int main() {
    const Box b{0, 0, 7, 7};
    ChannelCuts cut(b);
    cut.mask({3, 0, 1, 3}, false, true);
    cut.mask({3, 4, 1, 3}, false, true);
    cut.connect(0, false, {0, 2, 1, 1}, {6, 2, 1, 1});
    cut.connect(1, false, {0, 4, 1, 1}, {6, 4, 1, 1});
    J r;
    expect(cut.evaluate(&r) > 0, "one-cell cut must fail");
    expect(r["worstDeficit"] == 1 && r["cuts"][0]["available"] == 1 && r["cuts"][0]["required"] == 2,
           "incorrect lower bound");
    cut.legs.back().pipe = true;
    expect(cut.evaluate() == 0, "independent layers");
    cut.legs.back() = {1, false, cut.index({3, 3, 1, 1}), cut.index({4, 4, 1, 1})};
    expect(cut.evaluate() > 0, "pin on bottleneck");
    ChannelCuts cross(b);
    cross.connect(0, false, {0, 3, 1, 1}, {6, 3, 1, 1});
    cross.connect(1, false, {3, 0, 1, 1}, {3, 6, 1, 1});
    expect(cross.evaluate() == 0, "perpendicular bridge has one lane per axis");
    // A spare passage in an isolated chamber cannot serve the upper half.
    ChannelCuts rooms(b);
    rooms.mask({0, 4, 7, 1}, false, false);
    rooms.mask({3, 0, 1, 3}, false, false);
    rooms.connect(0, false, {1, 1, 1, 1}, {5, 1, 1, 1});
    rooms.connect(0, false, {5, 1, 1, 1}, {1, 2, 1, 1});
    expect(rooms.evaluate(&r) > 0 && r["worstDeficit"] == 1, "fold-back and local component");
    std::cout << "width tests OK\n";
}
