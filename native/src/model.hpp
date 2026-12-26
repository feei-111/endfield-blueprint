#pragma once
#include "grid.hpp"
#include <json/json.h>
#include <chrono>
#include <cmath>
#include <array>
#include <string>
#include <map>
#include <tuple>
namespace ef {
using J = Json::Value;
using Clock = std::chrono::steady_clock;
inline Box box(const J &a) {
    if (a.size() != 4)
        throw std::runtime_error("bad rectangle");
    Box b{a[0].asInt(), a[1].asInt(), a[2].asInt(), a[3].asInt()};
    if (b.w <= 0 || b.h <= 0 || b.w > MaxSide || b.h > MaxSide || std::abs(double(b.x)) > 20000 ||
        std::abs(double(b.y)) > 20000)
        throw std::runtime_error("bad rectangle extent");
    return b;
}
inline Box cell(const J &a) {
    return {a[0].asInt(), a[1].asInt(), 1, 1};
}
inline J json(Box b) {
    J j(Json::arrayValue);
    for (int v : {b.x, b.y, b.w, b.h})
        j.append(v);
    return j;
}
J energy(const J &input);
J audit(const J &input);
J place(const J &input);
J route(const J &input);
} // namespace ef
