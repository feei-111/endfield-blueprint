#include "model.hpp"
#include "capacity.hpp"
#include <numeric>
#include <random>
#include <limits>
#include <set>

namespace ef {
namespace {
struct Union {
    std::vector<int> p;
    explicit Union(int n) : p(n) { std::iota(p.begin(), p.end(), 0); }
    int root(int a) { return p[a] == a ? a : p[a] = root(p[a]); }
    void join(int a, int b) { p[root(b)] = root(a); }
};
struct Device {
    std::string id, type;
    Box body, power;
    int angle, separation;
    bool fixed, demand, through, under;
};
struct Pose {
    int x{}, y{}, q{};
    Box operator()(Box b) const { return b.turn(q).shift(x, y); }
};
enum Layer { Solid, Ductable, Formation, BeltPin, PipePin };
struct Tile {
    Box b;
    Layer k;
    int line;
};
struct Edge {
    int a, b;
    Box from, to;
    bool pipe;
    // Mandatory entry and exit cells in a moving formation, expressed in source coordinates.
    std::vector<std::pair<int, Box>> via;
};
struct Shape {
    std::vector<Tile> tiles;
    Box bounds;
    void add(Box b, Layer k, int line = -1) {
        tiles.push_back({b, k, line});
        bounds.include(b);
    }
};
struct Group {
    std::vector<int> ids, links;
    std::vector<Shape> turns;
    bool fixed = false, bus = false, magic = false, gas = false;
    int area = 0;
    bool conveyor = false;
    void rotate() {
        for (int q = 1; q < 4; q++) {
            Shape s;
            for (auto [b, k, line] : turns[0].tiles)
                s.add(b.turn(q), k, line);
            turns.push_back(std::move(s));
        }
    }
};
// A reserved first/last pipe tile may run over a bus. A projected area may
// contain plain conveyor/pipe segments, but never a device or another area.
struct Board {
    Plane body, banPipe, fields, belts, pipes, occupied;
    std::vector<std::pair<int, Box>> separated;
    int width;
    std::vector<int> bp, pp;
    explicit Board(Box b)
        : body(b.w, b.h), banPipe(body), fields(body), belts(body), pipes(body), occupied(body), width(b.w),
          bp(b.area(), -1), pp(bp) {}
    bool fits(const Shape &s, int dx, int dy) const {
        for (auto [tile, k, line] : s.tiles) {
            auto b = tile.shift(dx, dy);
            if (k == PipePin) {
                if (banPipe.hit(b) || (pipes.at(b.x, b.y) && pp[b.y * width + b.x] != line))
                    return false;
            } else if (k == BeltPin) {
                if (body.hit(b) || (belts.at(b.x, b.y) && bp[b.y * width + b.x] != line))
                    return false;
            } else if (body.hit(b) || fields.hit(b) || belts.hit(b) || (k == Solid && pipes.hit(b)))
                return false;
        }
        return true;
    }
    void stamp(const Shape &s, int dx, int dy) {
        for (auto [tile, k, line] : s.tiles) {
            auto b = tile.shift(dx, dy);
            if (k == PipePin) {
                pipes.set(b);
                pp[b.y * width + b.x] = line;
            } else if (k == BeltPin) {
                belts.set(b);
                bp[b.y * width + b.x] = line;
            } else if (k == Formation)
                fields.set(b);
            else {
                body.set(b);
                if (k == Solid)
                    banPipe.set(b);
            }
            occupied.set(b);
        }
    }
};
int distance(Box a, Box b) {
    return std::abs(a.x - b.x) + std::abs(a.y - b.y);
}
struct Solver {
    const J &in;
    Box board;
    std::vector<Device> d;
    std::map<std::string, int> index;
    std::vector<Group> groups;
    std::vector<int> owner, poles;
    std::vector<Edge> edges;
    std::vector<Pose> poses, best;
    std::vector<bool> placed;
    std::mt19937 rng;
    long long trials = 0;
    int bestCost = std::numeric_limits<int>::max(), maxPlaced = 0;
    std::string failure;
    Clock::time_point until;
    int id(const J &key) const { return index.at(key.asString()); }
    explicit Solver(const J &input)
        : in(input), board{0, 0, in["board"][0].asInt(), in["board"][1].asInt()},
          rng(in.get("seed", 1).asUInt()) {
        for (const auto &e : in["devices"]) {
            if (!index.emplace(e["id"].asString(), int(d.size())).second)
                throw std::runtime_error("duplicate device");
            d.push_back({e["id"].asString(), e["type"].asString(), box(e["box"]),
                         e.isMember("power") ? box(e["power"]) : Box{}, e["rotation"].asInt(),
                         e["separation"].asInt(), e["locked"].asBool(), e["requiresPower"].asBool(),
                         e["allowPipe"].asBool(), e["layer"] == "pipe" && e["allowBelt"].asBool()});
        }
        Union uf(int(d.size()));
        for (const auto &g : in["groups"])
            uf.join(id(g[0]), id(g[1]));
        for (const auto &cluster : in["preserveGroups"]) {
            if (!cluster.isArray() || cluster.empty())
                throw std::runtime_error("empty preserve group");
            for (const auto &v : cluster)
                uf.join(id(cluster[0]),id(v));
        }
        for (const auto &f : in["formations"]) {
            const auto &emit = f["emitters"];
            for (const auto &e : emit)
                uf.join(id(emit[0]["id"]), id(e["id"]));
        }
        std::map<std::string, int> anchors;
        for (const auto &f : in["formations"])
            anchors[f["id"].asString()] = id(f["emitters"][0]["id"]);
        // Preserve zero-length direct connections even when their cluster rotates.
        for (const auto &l : in["edges"]) {
            int a = id(l["from"]), b = id(l["to"]);
            if (l["cells"].empty())
                uf.join(a, b);
            else {
                Edge edge{a, b, cell(l["fromCell"]), cell(l["toCell"]), l["kind"] == "pipe", {}};
                for (const auto &c : l["crossings"]) {
                    int index = anchors.at(c["id"].asString());
                    for (const auto &x : c["lane"])
                        edge.via.emplace_back(index, cell(x));
                }
                edges.push_back(std::move(edge));
            }
        }
        // Optional seed: retain tightly coupled, small belt islands around gas
        // consumers, and one-tile links to warehouse docks. Other modules can float.
        if (in.get("islands", false).asBool()) {
            std::set<int> emitters;
            for (auto &g : in["gas"])
                emitters.insert(id(g["source"]));
            for (auto &l : in["edges"])
                if (l["cells"].size() == 1 && l["kind"] == "belt") {
                    int a = id(l["from"]), b = id(l["to"]);
                    auto dock = [&](int i) { return d[i].type == "unloader_1" || d[i].type == "loader_1"; };
                    if ((dock(a) || dock(b)) && d[a].body.y < board.h / 5 && d[a].body.area() <= 9 &&
                        d[b].body.area() <= 9 && board.contains(d[a].body) && board.contains(d[b].body))
                        uf.join(a, b);
                }
            for (int k = 0; k < 6; k++) {
                for (auto &e : edges)
                    if (!e.pipe && e.via.empty() && uf.root(e.a) != uf.root(e.b)) {
                        auto gas = [&](int i) {
                            return std::any_of(emitters.begin(), emitters.end(),
                                               [&](int v) { return uf.root(i) == uf.root(v); });
                        };
                        if (!gas(e.a) && !gas(e.b))
                            continue;
                        Box extent;
                        for (int j = 0; j < int(d.size()); j++)
                            if (uf.root(j) == uf.root(e.a) || uf.root(j) == uf.root(e.b))
                                extent.include(d[j].body);
                        if (extent.area() <= in.get("islandArea", 220).asInt())
                            uf.join(e.a, e.b);
                    }
            }
        }
        std::map<int, int> roots;
        for (int i = 0; i < int(d.size()); i++) {
            auto [it, made] = roots.emplace(uf.root(i), int(groups.size()));
            if (made) {
                groups.emplace_back();
                groups.back().turns.emplace_back();
            }
            owner.push_back(it->second);
            auto &a = groups[it->second];
            auto &v = d[i];
            a.ids.push_back(i);
            a.area += v.body.area();
            a.fixed |= v.fixed;
            a.bus |= v.type.starts_with("log_hongs_bus");
            a.gas |= v.separation > 0;
            a.turns[0].add(v.body, v.through ? Ductable : Solid);
        }
        for (const auto &f : in["formations"]) {
            auto &g = groups[owner[id(f["emitters"][0]["id"])]];
            g.magic = true;
            g.turns[0].add(box(f["box"]), Formation);
        }
        int j = 0;
        for (const auto &l : in["edges"])
            if (!l["cells"].empty()) {
                const auto &e = edges[j];
                int a = owner[e.a], b = owner[e.b];
                auto kind = l["kind"] == "pipe" ? PipePin : BeltPin;
                if (kind == BeltPin)
                    groups[a].conveyor = groups[b].conveyor = true;
                groups[a].turns[0].add(e.from, kind, j);
                groups[b].turns[0].add(e.to, kind, j);
                if (a != b) {
                    groups[a].links.push_back(j);
                    groups[b].links.push_back(j);
                }
                if (a == b && ((groups[a].gas && in.get("islands", false).asBool() &&
                    (!e.pipe || in.get("gasClear", false).asBool())) ||
                    (groups[a].magic && in.get("reserveArrays",false).asBool() && !e.pipe))) {
                    for (const auto &p : l["corridor"])
                        groups[a].turns[0].add(cell(p), kind, j);
                }
                ++j;
            }
        // An outlet at the very end of a long bus can seal off a whole side
        // of the map. Slide a contiguous row one tile inward if it has room.
        int clearance = in.get("clearance", 0).asInt();
        for (auto &g : groups) {
            Box b = g.turns[0].bounds;
            if (clearance > 0 && g.bus && !g.fixed && b.w >= board.w * 3 / 4 && b.y > board.h / 4) {
                if (b.w == board.w)
                    slideDocks(g);
                b = g.turns[0].bounds;
                if (b.w < board.w) {
                    const int margin = std::min(clearance, (board.h - b.h) / 2);
                    for (int y = b.y - margin; y < b.bottom() + margin; ++y)
                        g.turns[0].add({b.right(), y, 1, 1}, BeltPin, -2);
                }
            }
            g.rotate();
        }
        poses.resize(groups.size());
        placed.resize(groups.size());
    }
    void slideDocks(Group &g) {
        auto &s = g.turns[0];
        Box b = s.bounds;
        std::set<int> slide;
        int x = b.right(), y = -1;
        while (true) {
            bool found = false;
            for (int i : g.ids) {
                auto &t = d[i];
                if (t.body.right() != x || (y != -1 && y != t.body.y))
                    continue;
                if (t.type != "unloader_1" || t.body.h != 1)
                    return;
                x = t.body.x;
                y = t.body.y;
                slide.insert(i);
                found = true;
            }
            if (!found)
                break;
        }
        if (slide.empty() || x <= b.x)
            return;
        for (int i : g.ids)
            if (!slide.count(i) && d[i].body.right() >= b.right())
                return;
        for (int i : slide)
            for (const auto &l : in["edges"])
                if (l["from"] == d[i].id && l["cells"].empty())
                    return;
        for (int i : slide)
            d[i].body.x--;
        for (int i = 0; i < int(g.ids.size()); i++)
            s.tiles[i].b = d[g.ids[i]].body;
        for (int j = 0; j < int(edges.size()); j++)
            if (slide.count(edges[j].a)) {
                auto &a = edges[j].from;
                for (auto &t : s.tiles)
                    if (t.line == j && distance(t.b, a) == 0)
                        t.b.x--;
                a.x--;
            }
        s.bounds = {};
        for (auto &t : s.tiles)
            s.bounds.include(t.b);
    }
    Box pos(int i) const { return poses[owner[i]](d[i].body); }
    bool apart(int gi, Pose p, const Board &grid) const {
        if (!groups[gi].gas)
            return true;
        for (int i : groups[gi].ids)
            if (d[i].separation)
                for (const auto &[j, b] : grid.separated)
                    if (d[i].type == d[j].type && p(d[i].body).expand(d[i].separation).hits(b))
                        return false;
        return true;
    }
    void put(Board &grid, int gi, Pose p) {
        poses[gi] = p;
        placed[gi] = true;
        const auto &g = groups[gi];
        grid.stamp(g.turns[p.q], p.x, p.y);
        for (int i : g.ids)
            if (d[i].separation)
                grid.separated.emplace_back(i, pos(i));
    }
    bool locate(Board &grid, int gi, int attempt, const Plane *electric = nullptr) {
        auto &g = groups[gi];
        auto orig = g.turns[0].bounds;
        if (g.fixed) {
            if (!board.contains(orig) || !grid.fits(g.turns[0], 0, 0) || !apart(gi, {}, grid))
                return false;
            put(grid, gi, {});
            return true;
        }
        int minimum = std::numeric_limits<int>::max();
        Pose winner;
        if (electric) {
            minimum = 0;
            winner = poses[gi];
            for (int i : g.links) {
                auto &e = edges[i];
                if (e.via.empty())
                    minimum += cost(e);
                else {
                    bool left = owner[e.a] == gi;
                    auto [j, b] = left ? e.via.front() : e.via.back();
                    minimum += distance(winner(left ? e.from : e.to), poses[owner[j]](b));
                }
            }
        }
        int perturb = attempt == 0 ? 0 : int(rng() % (g.magic || g.bus ? 4 : 8));
        // Each connection contributes a Manhattan lower estimate. Compare exposed port
        // positions, not bounding boxes, so quarter turns and staggered buses compete.
        for (int q = 0; q < 4; q++) {
            auto &s = g.turns[q];
            const auto b = s.bounds;
            if (b.w > board.w || b.h > board.h)
                continue;
            std::vector<std::pair<int, int>> links;
            for (int k : g.links) {
                const Edge &e = edges[k];
                bool left = owner[e.a] == gi;
                int other = owner[left ? e.b : e.a];
                if (!placed[other])
                    continue;
                Box a = (left ? e.from : e.to).turn(q), t = poses[other](left ? e.to : e.from);
                if (!e.via.empty()) {
                    auto [anchor, b] = left ? e.via.front() : e.via.back();
                    if (placed[owner[anchor]])
                        t = poses[owner[anchor]](b);
                }
                links.emplace_back(t.x - a.x, t.y - a.y);
            }
            // The Manhattan objective is separable. Compute O(W+H) scores and
            // test the occupancy masks only at translations that can improve it.
            int base = electric ? 0 : attempt % 3 == 0 ? 12 : attempt % 3 == 1 ? 4 : 2;
            int driftX = perturb ? int(rng() % (2 * perturb + 1)) - perturb : 0;
            int driftY = perturb ? int(rng() % (2 * perturb + 1)) - perturb : 0;
            if (g.bus && orig.w > board.w * 3 / 4 && orig.y < board.h / 5)
                driftY = attempt % 3;
            if (g.bus && orig.w > board.w * 3 / 4 && orig.y > board.h / 5)
                driftY = attempt % 4;
            int xs[MaxSide], ys[MaxSide];
            for (int x = 0; x <= board.w - b.w; x++) {
                xs[x] = base * std::abs(x - orig.x - driftX);
                for (auto [u, v] : links)
                    xs[x] += (electric ? 1 : 3) * std::abs(x - b.x - u);
            }
            for (int y = 0; y <= board.h - b.h; y++) {
                ys[y] = base * std::abs(y - orig.y - driftY) + (q && !electric ? 4 : 0);
                for (auto [u, v] : links)
                    ys[y] += (electric ? 1 : 3) * std::abs(y - b.y - v);
            }
            if (g.conveyor && !g.bus && !electric) {
                for (int i = 0; i < int(d.size()); i++)
                    if (placed[owner[i]] && d[i].type == "log_hongs_bus" &&
                        groups[owner[i]].turns[0].bounds.w >= 3 * board.w / 4 && poses[owner[i]].q == 0) {
                        const auto &line = d[i].body;
                        auto current = pos(i);
                        // Large storage lines partition belt space. Keep each side's loads together.
                        for (int y = 0; y <= board.h - b.h; y++) {
                            if ((orig.y >= line.bottom() && y < current.bottom()) ||
                                (orig.bottom() <= line.y && y + b.h > current.y))
                                ys[y] += 6;
                        }
                    }
            }
            // Start at the estimated optimum to reject expensive tests early.
            int cx = int(std::min_element(xs, xs + board.w - b.w + 1) - xs);
            int cy = int(std::min_element(ys, ys + board.h - b.h + 1) - ys);
            auto tryAt = [&](int x, int y) {
                int cost = xs[x] + ys[y];
                if (cost >= minimum)
                    return;
                trials++;
                Pose p{x - b.x, y - b.y, q};
                if (!grid.fits(s, p.x, p.y) || !apart(gi, p, grid))
                    return;
                if (electric) {
                    for (int i : g.ids)
                        if (d[i].demand && !electric->hit(p(d[i].body)))
                            return;
                }
                winner = p;
                minimum = cost;
            };
            tryAt(cx, cy);
            for (int y = 0; y <= board.h - b.h; y++)
                if (ys[y] + xs[cx] < minimum)
                    for (int x = 0; x <= board.w - b.w; x++)
                        tryAt(x, y);
        }
        if (minimum == std::numeric_limits<int>::max())
            return false;
        put(grid, gi, winner);
        return true;
    }
    bool power(Board &grid) {
        std::vector<int> need;
        for (int i = 0; i < int(d.size()); i++)
            if (d[i].demand)
                need.push_back(i);
        auto cover = [&](Box area) { std::erase_if(need, [&](int j) { return pos(j).hits(area); }); };
        for (int i = 0; i < int(d.size()); i++)
            if (d[i].power.w && placed[owner[i]])
                cover(poses[owner[i]](d[i].power));
        for (int gi : poles) {
            auto &v = d[groups[gi].ids[0]];
            if (need.empty()) {
                if (!locate(grid, gi, 0)) {
                    failure = "pole space: " + v.id;
                    return false;
                }
                continue;
            }
            int score = 0;
            Pose chosen;
            // Weighted set cover: constrained consumers have priority.
            struct Spot {
                Pose p;
                std::vector<int> hits;
            };
            std::vector<Spot> spots;
            std::vector<int> counts(d.size());
            for (int y = 0; y <= board.h - v.body.h; y++)
                for (int x = 0; x <= board.w - v.body.w; x++) {
                    Pose p{x - v.body.x, y - v.body.y, 0};
                    if (grid.occupied.hit(p(v.body)))
                        continue;
                    Box area = p(v.power);
                    Spot spot{p, {}};
                    for (int j : need)
                        if (area.hits(pos(j))) {
                            counts[j]++;
                            spot.hits.push_back(j);
                        }
                    if (!spot.hits.empty())
                        spots.push_back(std::move(spot));
                }
            for (int j : need)
                if (!counts[j]) {
                    failure = "power access: " + d[j].id;
                    return false;
                }
            for (const auto &s : spots) {
                int value = 0;
                for (int j : s.hits)
                    value += 10000 + 24000 / counts[j];
                value -= std::abs(s.p.x) + std::abs(s.p.y);
                if (value > score) {
                    score = value;
                    chosen = s.p;
                }
            }
            if (!score) {
                failure = "power space";
                return false;
            }
            put(grid, gi, chosen);
            cover(chosen(v.power));
        }
        if (!need.empty())
            failure = "power coverage: " + d[need.front()].id;
        return need.empty();
    }
    int cost(const Edge &e) const {
        Box start = poses[owner[e.a]](e.from);
        int sum = 0;
        for (auto [i, b] : e.via) {
            Box through = poses[owner[i]](b);
            sum += distance(start, through);
            start = through;
        }
        return sum + distance(start, poses[owner[e.b]](e.to));
    }
    int total() const {
        int result = 0;
        for (const auto &e : edges)
            result += cost(e);
        return result;
    }
    // A fixed-order coordinate descent, leaving anchors, coverage and all hard groups intact.
    void tighten() {
        Plane electric(board.w, board.h);
        for (int i = 0; i < int(d.size()); i++)
            if (d[i].power.w)
                electric.set(poses[owner[i]](d[i].power));
        for (int pass = 0; pass < 3; pass++) {
            int previous = total();
            for (int gi = 0; gi < int(groups.size()); gi++) {
                auto &g = groups[gi];
                if (g.fixed || g.gas || g.bus || g.magic || g.links.empty() || d[g.ids.front()].power.w)
                    continue;
                if (Clock::now() > until)
                    return;
                Board grid(board);
                for (int j = 0; j < int(groups.size()); j++)
                    if (j != gi)
                        put(grid, j, poses[j]);
                locate(grid, gi, 0, &electric);
            }
            if (total() >= previous)
                break;
        }
    }
    // Estimate only topological reachability. Label empty connected components on each layer.
    // No path expansion per edge, no allocation of lanes, bridges or throughput.
    int evaluations = 0;
    struct Access {
        int gaps = 0, penalty = 0;
        std::set<int> affected;
    };
    Access access(bool detail = false) {
        ++evaluations;
        const int stride = board.w + 2, n = stride * (board.h + 2);
        std::vector<int> labels(n), sizes(n), queue(n);
        Access status;
        auto key = [&](Box a) { return (a.y + 1) * stride + a.x + 1; };
        for (bool pipe : {false, true}) {
            std::fill(labels.begin(), labels.end(), -1);
            for (int y = 1; y <= board.h; y++)
                std::fill_n(&labels[y * stride + 1], board.w, 0);
            for (int i = 0; i < int(d.size()); i++) {
                if (pipe ? d[i].through : d[i].under)
                    continue;
                Box b = pos(i);
                for (int k = key(b), y = 0; y < b.h; y++, k += stride)
                    std::fill_n(&labels[k], b.w, -1);
            }
            int label = 0;
            for (int k = stride + 1; k < n - stride; k++)
                if (!labels[k]) {
                    queue[0] = k;
                    labels[k] = ++label;
                    int last = 1;
                    for (int front = 0; front < last; front++) {
                        int t = queue[front];
                        for (int j : {t - 1, t + 1, t - stride, t + stride})
                            if (!labels[j]) {
                                labels[j] = label;
                                queue[last++] = j;
                            }
                    }
                    sizes[label] = last;
                }
            for (auto &e : edges)
                if (e.pipe == pipe) {
                    int a = labels[key(poses[owner[e.a]](e.from))], b = labels[key(poses[owner[e.b]](e.to))];
                    bool ok = a > 0 && a == b;
                    for (auto [i, t] : e.via)
                        if (a != labels[key(poses[owner[i]](t))])
                            ok = false;
                    if (ok && a > 0 && sizes[a] < 32)
                        status.penalty += 80 / sizes[a];
                    if (!ok) {
                        status.gaps++;
                        status.penalty += 10000 + 240 / std::max(1, a > 0 ? sizes[a] : 0) +
                                          240 / std::max(1, b > 0 ? sizes[b] : 0);
                        if (detail) {
                            status.affected.insert(owner[e.a]);
                            status.affected.insert(owner[e.b]);
                        }
                    }
                }
        }
        return status;
    }
    // Preserve every power user while moving individual groups away from sealed pockets.
    void openSpace() {
        int last = std::numeric_limits<int>::max();
        for (int pass = 0; pass < 14; pass++) {
            auto measure = access(true);
            if (!measure.gaps && pass == 0)
                return;
            int minimum = (measure.gaps ? measure.penalty : 0) + total();
            if (last <= minimum && pass >= 6)
                break;
            last = minimum;
            std::vector<int> order;
            for (int i = 0; i < int(groups.size()); i++)
                if (!groups[i].fixed)
                    order.push_back(i);
            std::stable_sort(order.begin(), order.end(), [&](int a, int b) {
                return measure.affected.count(a) > measure.affected.count(b);
            });
            for (int gi : order) {
                if (Clock::now() >= until)
                    return;
                auto &g = groups[gi];
                const auto old = poses[gi];
                Pose winner = old;
                const auto origin = old(g.turns[0].bounds);
                Board grid(board);
                Plane power(board.w, board.h);
                for (int j = 0; j < int(groups.size()); j++)
                    if (j != gi)
                        put(grid, j, poses[j]);
                for (int j = 0; j < int(d.size()); j++)
                    if (d[j].power.w && owner[j] != gi)
                        power.set(poses[owner[j]](d[j].power));
                std::vector<Box> need;
                const Box supply = d[g.ids[0]].power;
                if (supply.w)
                    for (int j = 0; j < int(d.size()); j++)
                        if (d[j].demand && !power.hit(pos(j)))
                            need.push_back(pos(j));
                bool target = measure.affected.count(gi);
                if (!measure.gaps && g.links.empty())
                    continue;
                const int reach = !measure.gaps ? std::max(board.w, board.h)
                                  : target      ? std::min(72, 7 + pass * 6)
                                  : pass % 2    ? 5
                                                : 2;
                const int turns = supply.w ? 1 : 4;
                std::vector<std::pair<int, Pose>> options;
                for (int q = 0; q < turns; q++) {
                    const auto &s = g.turns[q];
                    Box b = s.bounds;
                    for (int y = std::max(0, origin.y - reach); y <= std::min(board.h - b.h, origin.y + reach);
                         y++)
                        for (int x = std::max(0, origin.x - reach);
                             x <= std::min(board.w - b.w, origin.x + reach); x++) {
                            Pose p{x - b.x, y - b.y, q};
                            if (p.q == old.q && p.x == old.x && p.y == old.y)
                                continue;
                            trials++;
                            if (!grid.fits(s, p.x, p.y) || !apart(gi, p, grid))
                                continue;
                            bool ok = true;
                            for (int i : g.ids)
                                if (d[i].demand && !power.hit(p(d[i].body)))
                                    ok = false;
                            for (auto box : need)
                                if (!box.hits(p(supply)))
                                    ok = false;
                            if (!ok)
                                continue;
                            poses[gi] = p;
                            int length = 0;
                            for (int j : g.links)
                                length += cost(edges[j]);
                            options.emplace_back(length * 2 + distance(origin, p(g.turns[0].bounds)), p);
                        }
                }
                const int limit = std::min(int(options.size()), target ? 96 : 12);
                std::partial_sort(options.begin(), options.begin() + limit, options.end(),
                                  [](const auto &a, const auto &b) { return a.first < b.first; });
                for (int j = 0; j < limit; j++) {
                    poses[gi] = options[j].second;
                    auto trial = access();
                    int score = (measure.gaps || trial.gaps ? trial.penalty : 0) + total();
                    if (score < minimum) {
                        winner = poses[gi];
                        minimum = score;
                    }
                }
                poses[gi] = winner;
            }
        }
    }
    int widthPenalty(J *report = nullptr) const {
        ChannelCuts checks(board);
        for (int i = 0; i < int(d.size()); i++)
            checks.mask(pos(i), d[i].under, d[i].through);
        std::vector<std::string> names;
        if (report)
            for (auto &e : in["edges"])
                if (!e["cells"].empty())
                    names.push_back(e["id"].asString());
        for (int i = 0; i < int(edges.size()); i++) {
            auto &e = edges[i];
            auto p = poses[owner[e.a]](e.from);
            for (auto [j, b] : e.via) {
                Box q = poses[owner[j]](b);
                checks.connect(i, e.pipe, p, q);
                p = q;
            }
            checks.connect(i, e.pipe, p, poses[owner[e.b]](e.to));
        }
        return checks.evaluate(report, &names);
    }
    int checked = 0, blocked = 0;
    std::vector<Pose> fallback;
    int fallbackCost = std::numeric_limits<int>::max();
    void attempt(int t) {
        Board grid(board);
        poles.clear();
        std::fill(placed.begin(), placed.end(), false);
        std::vector<std::pair<int, int>> rank;
        for (int i = 0; i < int(groups.size()); i++) {
            const auto &g = groups[i];
            auto &v = d[g.ids.front()];
            if (!g.fixed && g.ids.size() == 1 && v.power.w) {
                poles.push_back(i);
                continue;
            }
            int weight = g.fixed   ? 100000
                         : g.bus   ? 30000
                         : g.magic ? 20000
                         : g.gas   ? 10000
                                   : g.area * 20 + int(g.links.size()) * 3;
            if (t && !g.fixed)
                weight += rng() % 120;
            if (g.conveyor && !g.bus && !g.fixed && t % 5)
                weight += 165;
            if (!g.fixed && t % 4 != 3 && g.area <= 10 && !g.bus &&
                std::none_of(g.ids.begin(), g.ids.end(), [&](int j) { return d[j].demand; }))
                weight -= 800;
            rank.emplace_back(-weight, i);
        }
        std::sort(rank.begin(), rank.end());
        int count = 0;
        bool covered = false;
        for (auto [priority, i] : rank) {
            if (priority > 0 && !covered) {
                if (!power(grid))
                    return;
                covered = true;
            }
            if (Clock::now() > until) {
                failure = "time budget";
                return;
            }
            if (!locate(grid, i, t)) {
                failure = (groups[i].fixed ? "locked: " : "space: ") + d[groups[i].ids.front()].id;
                return;
            }
            count += groups[i].ids.size();
            maxPlaced = std::max(maxPlaced, count);
        }
        if (!covered && !power(grid))
            return;
        const auto reach = access();
        int cost = total() + reach.gaps * 9;
        {
            const int bottlenecks = widthPenalty();
            ++checked;
            if (bottlenecks || reach.gaps) {
                ++blocked;
                int estimate = cost + 2 * bottlenecks;
                if (estimate < fallbackCost) {
                    fallback = poses;
                    fallbackCost = estimate;
                }
                return;
            }
        }
        if (cost < bestCost) {
            best = poses;
            bestCost = cost;
        }
    }
    J solve() {
        J out;
        out["groups"] = int(groups.size());
        auto seconds = in.get("seconds", 10).asInt();
        int attempts = in.get("attempts", 12).asInt();
        until = Clock::now() + std::chrono::seconds(seconds);
        int t = 0;
        for (; t < attempts && Clock::now() < until; t++) {
            attempt(t);
            if (failure.starts_with("locked: ")) {
                ++t;
                break;
            }
        }
        out["attempts"] = t;
        out["widthCandidates"] = checked;
        out["widthRejected"] = blocked;
        // Only repair the best rejected draft if no placement passed all cuts.
        bool preserve = !best.empty() && checked;
        if (best.empty())
            best = fallback;
        out["tests"] = Json::Int64(trials);
        out["found"] = !best.empty();
        if (best.empty()) {
            out["reason"] = failure;
            out["placedBeforePower"] = maxPlaced;
            return out;
        }
        poses = best;
        out["initialDistance"] = total();
        std::fill(placed.begin(), placed.end(), true);
        tighten();
        out["beforeAccess"] = access().gaps;
        openSpace();
        if (preserve && (widthPenalty() || access().gaps))
            poses = best;
        widthPenalty(&out["capacity"]);
        out["disconnected"] = access().gaps;
        out["connectivityTests"] = evaluations;
        best = poses;
        out["tests"] = Json::Int64(trials);
        out["estimatedDistance"] = total();
        for (int i = 0; i < int(d.size()); i++) {
            Pose p = best[owner[i]];
            Box b = p(d[i].body);
            auto &o = out["poses"][d[i].id];
            o["x"] = b.x;
            o["y"] = b.y;
            o["rotation"] = (d[i].angle + 90 * p.q) % 360;
        }
        return out;
    }
};
} // namespace
J place(const J &input) {
    return Solver(input).solve();
}
} // namespace ef
