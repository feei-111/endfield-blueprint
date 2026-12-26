#include "capacity.hpp"
#include <numeric>
#include <algorithm>
namespace ef {
int ChannelCuts::index(Box b) const {
    if (b.x < 0 || b.x >= w || b.y < 0 || b.y >= h)
        throw std::runtime_error("channel terminal outside board");
    return w * b.y + b.x;
}
void ChannelCuts::connect(int edge, bool pipe, Box a, Box b) {
    legs.push_back({edge, pipe, index(a), index(b)});
}
void ChannelCuts::mask(Box b, bool beltFree, bool pipeFree) {
    if (!Box{0, 0, w, h}.contains(b))
        throw std::runtime_error("channel obstacle outside board");
    const int flags = (!beltFree ? 1 : 0) | (!pipeFree ? 2 : 0);
    for (int y = b.y; y < b.bottom(); y++)
        for (int x = b.x; x < b.right(); x++)
            blocked[y * w + x] |= flags;
}
// Grow a half-board from each of its four sides. A connected component in
// that half has to carry every demand leaving it through its own frontier.
// A perpendicular bridge never adds a second slot across the same grid edge.
int ChannelCuts::evaluate(J *output, const std::vector<std::string> *names) const {
    struct Cut {
        int deficit, need, free, axis, at, side, layer;
        std::vector<int> slots, links;
    };
    std::vector<Cut> cuts;
    int n = w * h, score = 0, worst = 0, inspected = 0, bad = 0;
    std::vector<int> parent(n), supply(n), demand(n), touched;
    auto root = [&](int k) {
        while (parent[k] != k) {
            parent[k] = parent[parent[k]];
            k = parent[k];
        }
        return k;
    };
    auto join = [&](int a, int b) {
        a = root(a);
        b = root(b);
        if (a != b)
            parent[b] = a;
    };
    for (int layer = 0; layer <= 1; layer++) {
        const int flag = 1 << layer;
        std::vector<Demand> requests;
        for (auto l : legs)
            if (int(l.pipe) == layer)
                requests.push_back(l);
        if (requests.empty())
            continue;
        for (int axis : {0, 1})
            for (int dir : {1, -1}) {
                const int extent = axis ? h : w, len = axis ? w : h, step = axis ? w : 1, across = axis ? 1 : w;
                std::fill(parent.begin(), parent.end(), -1);
                for (int i = 0; i < extent - 1; i++) {
                    int v = dir == 1 ? i : extent - i - 1;
                    auto cellAt = [&](int j) { return v * step + j * across; };
                    for (int j = 0; j < len; j++) {
                        const int k = cellAt(j);
                        if (blocked[k] & flag)
                            continue;
                        parent[k] = k;
                        if (i && parent[k - dir * step] >= 0)
                            join(k, k - dir * step);
                        if (j && parent[k - across] >= 0)
                            join(k, k - across);
                    }
                    auto component = [&](int p) { return parent[p] < 0 ? -1 : root(p); };
                    auto add = [&](int p, bool need) {
                        if (p < 0)
                            return;
                        if (!supply[p] && !demand[p])
                            touched.push_back(p);
                        if (need)
                            demand[p]++;
                        else
                            supply[p]++;
                    };
                    for (int j = 0; j < len; j++) {
                        int k = cellAt(j);
                        if (!(blocked[k + dir * step] & flag))
                            add(component(k), false);
                    }
                    for (auto &l : requests) {
                        int a = component(l.a), b = component(l.b);
                        if (a != b) {
                            add(a, true);
                            add(b, true);
                        }
                    }
                    for (int p : touched) {
                        const int missing = demand[p] - supply[p];
                        if (demand[p])
                            inspected++;
                        if (missing > 0) {
                            score += missing;
                            worst = std::max(worst, missing);
                            bad++;
                            if (output) {
                                Cut c{missing, demand[p], supply[p], axis, dir == 1 ? v : v - 1,
                                      dir,     layer,     {},        {}};
                                for (int j = 0; j < len; j++) {
                                    int k = cellAt(j);
                                    if (component(k) == p && !(blocked[k + dir * step] & flag))
                                        c.slots.push_back(j);
                                }
                                for (auto &l : requests)
                                    if ((component(l.a) == p) != (component(l.b) == p))
                                        c.links.push_back(l.edge);
                                cuts.push_back(std::move(c));
                            }
                        }
                        supply[p] = demand[p] = 0;
                    }
                    touched.clear();
                }
            }
    }
    if (output) {
        auto &r = *output;
        r["feasible"] = !bad;
        r["overloaded"] = bad;
        r["tested"] = inspected;
        r["worstDeficit"] = worst;
        r["cuts"] = J(Json::arrayValue);
        std::stable_sort(cuts.begin(), cuts.end(), [](auto &a, auto &b) { return a.deficit > b.deficit; });
        for (auto &c : cuts) {
            J row;
            row["kind"] = c.layer ? "pipe" : "belt";
            row["axis"] = c.axis ? "y" : "x";
            row["after"] = c.at;
            row["side"] = c.side == 1 ? "lower" : "upper";
            row["required"] = c.need;
            row["available"] = c.free;
            row["missing"] = c.deficit;
            row["slots"] = J(Json::arrayValue);
            for (int p : c.slots)
                row["slots"].append(p);
            for (int j : c.links)
                row["edges"].append(names ? names->at(j) : std::to_string(j));
            r["cuts"].append(row);
        }
    }
    return score;
}
J widthCheck(const J &doc) {
    int w = doc["board"][0].asInt(), h = doc["board"][1].asInt();
    if (w < 1 || h < 1 || w > MaxSide || h > MaxSide)
        throw std::runtime_error("bad capacity board");
    ChannelCuts cuts({0, 0, w, h});
    for (auto &e : doc["devices"])
        cuts.mask(box(e["box"]), e["beltFree"].asBool(), e["pipeFree"].asBool());
    std::vector<std::string> names;
    for (auto &e : doc["edges"]) {
        const bool pipe = e["kind"] == "pipe";
        int id = int(names.size());
        names.push_back(e["id"].asString());
        Box p = cell(e["fromCell"]);
        for (auto &t : e["crossings"])
            for (auto &q : t["lane"]) {
                Box a = cell(q);
                cuts.connect(id, pipe, p, a);
                p = a;
            }
        cuts.connect(id, pipe, p, cell(e["toCell"]));
    }
    J result;
    cuts.evaluate(&result, &names);
    return result;
}
} // namespace ef
