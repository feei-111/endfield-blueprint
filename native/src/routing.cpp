#include "model.hpp"
#include "capacity.hpp"
#include <cmath>
#include <algorithm>
#include <array>
#include <numeric>
#include <queue>
#include <random>
#include <set>
#include <vector>
#include <limits>

// A path owns a pair of sides of each tile. A turn consumes the entire layer,
// while a straight can share its tile with one perpendicular straight.
namespace ef {
namespace {
constexpr int INF = 100000000;
struct Tile {
    int horizontal = 0, vertical = 0, turns = 0;
    int history = 0, crossing = 0;
    bool blocked = false;
    int load() const { return turns + horizontal + vertical; }
    bool bridge() const { return horizontal && vertical; }
    int excess() const { return std::max(0, load() - 1 - int(bridge())); }
    int conflict(int d, int z) const {
        return turns + (d != z ? horizontal + vertical : (d & 1 ? horizontal : vertical));
    }
    void edit(int d, int z, int amount) { (d != z ? turns : (d & 1 ? horizontal : vertical)) += amount; }
};
struct Step {
    int at, d, z;
};
using Path = std::vector<Step>;
struct Segment {
    int start, dir, end, exit;
};
struct Net {
    std::string id;
    int layer;
    std::vector<Segment> legs;
    std::vector<Path> lanes;
    Path original, path;
    int attempts = 0;
};
struct Visit {
    int f, g, state;
    bool operator<(const Visit &b) const { return f == b.f ? g < b.g : f > b.f; }
};
struct Router {
    int w, h, pitch, n, delta[4], crossPrice = 4, turnPrice = 2;
    std::array<std::vector<Tile>, 2> layer;
    std::vector<int> zone, dist, prev, dirty, used;
    std::vector<Net> nets;
    std::mt19937 rng;
    Clock::time_point deadline;
    int expanded = 0, reroutes = 0, round = 0, passes = 0, maxRounds;
    int position(const J &p) const {
        int x = p[0].asInt(), y = p[1].asInt();
        if (x < 0 || y < 0 || x >= w || y >= h)
            throw std::runtime_error("route endpoint out of bounds");
        return (y + 1) * pitch + x + 1;
    }
    int direction(int a, int b) const {
        for (int d = 0; d < 4; d++)
            if (a + delta[d] == b)
                return d;
        throw std::runtime_error("route has non-adjacent waypoints");
    }
    int distance(int a, int b) const {
        return std::abs(a % pitch - b % pitch) + std::abs(a / pitch - b / pitch);
    }
    void mark(Box b, int kind) {
        if (!Box{0, 0, w, h}.contains(b))
            throw std::runtime_error("routing obstacle outside board");
        for (int y = b.y; y < b.bottom(); ++y)
            for (int x = b.x; x < b.right(); ++x) {
                int k = (y + 1) * pitch + x + 1;
                if (kind == 2)
                    zone[k] = 1;
                else
                    layer[kind][k].blocked = true;
            }
    }
    explicit Router(const J &doc)
        : w(doc["board"][0].asInt()), h(doc["board"][1].asInt()), pitch(w + 2), n((h + 2) * pitch),
          delta{-pitch, 1, pitch, -1}, rng(doc["routing"].get("seed", 1).asUInt()) {
        const auto &cfg = doc["routing"];
        maxRounds = cfg.get("rounds", 100).asInt();
        deadline = Clock::now() + std::chrono::milliseconds(cfg.get("ms", 30000).asInt());
        if (w <= 0 || h <= 0 || w > MaxSide || h > MaxSide)
            throw std::runtime_error("invalid routing board");
        layer[0].resize(n);
        layer[1].resize(n);
        zone.resize(n);
        dist.assign(4 * n, INF);
        prev.resize(4 * n);
        used.resize(n);
        for (int k = 0; k < n; k++)
            if (k < pitch || k >= n - pitch || k % pitch == 0 || k % pitch == pitch - 1)
                layer[0][k].blocked = layer[1][k].blocked = true;
        for (const auto &e : doc["devices"]) {
            if (!e["beltFree"].asBool())
                mark(box(e["box"]), 0);
            if (!e["pipeFree"].asBool())
                mark(box(e["box"]), 1);
        }
        for (const auto &f : doc["formations"])
            mark(box(f["box"]), 2);
        for (const auto &e : doc["edges"]) {
            Net net{};
            net.id = e["id"].asString();
            net.layer = e["kind"] == "pipe";
            int a = position(e["fromCell"]), b = position(e["toCell"]), d = e["d"].asInt(), z = e["z"].asInt();
            if (d < 0 || d > 3 || z < 0 || z > 3)
                throw std::runtime_error("invalid route direction");
            int next = a, enter = d;
            for (auto &p : e["original"]) {
                int k = position(p), u = p[2].asInt(), v = p[3].asInt();
                if (u != enter || k != next || v < 0 || v >= 4 || v == (u ^ 2) || layer[net.layer][k].blocked)
                    throw std::runtime_error("illegal seed step " + net.id);
                net.original.push_back({k, u, v});
                next = k + delta[v];
                enter = v;
            }
            if (!net.original.empty() && (net.original.back().at != b || enter != z))
                throw std::runtime_error("illegal seed endpoint " + net.id);
            for (const auto &t : e["crossings"]) {
                auto &lane = t["lane"];
                if (lane.empty())
                    throw std::runtime_error("empty formation lane");
                int entry = position(lane[0]), exit = position(lane[lane.size() - 1]);
                const int u = t["incoming"].asInt(), v = t["outgoing"].asInt();
                if (u < 0 || u > 3 || v < 0 || v > 3)
                    throw std::runtime_error("invalid crossing direction");
                net.legs.push_back({a, d, entry - delta[u], u});
                Path middle;
                int pd = u;
                for (int j = 0; j < int(lane.size()); ++j) {
                    int k = position(lane[j]),
                        pz = j + 1 < int(lane.size()) ? direction(k, position(lane[j + 1])) : v;
                    if (!zone[k] || net.layer || pz == (pd ^ 2))
                        throw std::runtime_error("invalid formation lane");
                    middle.push_back({k, pd, pz});
                    pd = pz;
                }
                net.lanes.push_back(middle);
                a = exit + delta[v];
                d = v;
            }
            net.legs.push_back({a, d, b, z});
            nets.push_back(std::move(net));
        }
    }
    void edit(const Net &net, int amount) {
        for (auto s : net.path)
            layer[net.layer][s.at].edit(s.d, s.z, amount);
    }
    bool crossBad(int k) const {
        return layer[1][k].bridge() && (layer[0][k].load() || layer[0][k].blocked || zone[k]);
    }
    int cost(int l, int k, int d, int z, bool hard) const {
        auto &t = layer[l][k];
        if (t.blocked || (!l && zone[k]) || z == (d ^ 2))
            return INF;
        const int lane = 1 << (d & 1);
        if (used[k] && (d != z || (used[k] & lane)))
            return INF;
        const bool bridge = d == z && ((d & 1 ? t.vertical : t.horizontal) || used[k]);
        const bool overlap = l ? (bridge && (layer[0][k].blocked || layer[0][k].load())) : layer[1][k].bridge();
        const int bad = t.conflict(d, z) + int(overlap);
        if ((hard && bad) || (l && bridge && (layer[0][k].blocked || zone[k])))
            return INF;
        return 10 + turnPrice * (d != z) + int(bridge) * crossPrice + bad * (22 + std::min(round, 45) * 6) +
               (hard ? 0 : t.history + (bridge ? t.crossing : 0));
    }
    // Directed A*. A mandatory formation passage splits a net into ordered legs.
    bool leg(int l, Segment e, Path &path, bool hard) {
        auto [a, d, b, z] = e;
        if (a < 0 || a >= n || b < 0 || b >= n || layer[l][a].blocked || layer[l][b].blocked)
            return false;
        if (!l && (zone[a] || zone[b])) {
            return a == b + delta[z] && d == z;
        }
        for (int i : dirty)
            dist[i] = INF;
        dirty.clear();
        std::priority_queue<Visit> queue;
        int start = 4 * a + d, finish = -1, best = INF;
        dirty.push_back(start);
        dist[start] = 0;
        prev[start] = -1;
        queue.push({distance(a, b) * 10, 0, start});
        while (!queue.empty()) {
            const auto [f, g, state] = queue.top();
            queue.pop();
            if (f >= best)
                break;
            if (g != dist[state])
                continue;
            ++expanded;
            int p = state / 4, u = state % 4;
            if (p == b) {
                int value = g + cost(l, p, u, z, hard);
                if (value < best) {
                    finish = state;
                    best = value;
                }
                continue;
            }
            for (int j : {0, 1, 3}) {
                const int v = (u + j) % 4, t = p + delta[v], next = 4 * t + v;
                if (layer[l][t].blocked || (!l && zone[t]))
                    continue;
                int value = g + cost(l, p, u, v, hard);
                if (value >= dist[next])
                    continue;
                int score = value + 10 * distance(t, b);
                if (score >= best)
                    continue;
                if (dist[next] == INF)
                    dirty.push_back(next);
                prev[next] = state;
                dist[next] = value;
                queue.push({score, value, next});
            }
        }
        if (finish < 0)
            return false;
        const int begin = int(path.size());
        for (int i = finish; i != -1; i = prev[i]) {
            int u = i % 4, k = i / 4;
            path.push_back({k, u, z});
            z = u;
        }
        std::reverse(path.begin() + begin, path.end());
        return true;
    }
    bool attempt(Net &net, bool hard, bool backwards, int penalty = -1) {
        Path candidate;
        bool ok = true;
        for (int i = 0; i < int(net.legs.size()); ++i) {
            const int old = candidate.size();
            auto e = net.legs[i];
            if (backwards) {
                e = net.legs[net.legs.size() - 1 - i];
                e = {e.end, e.exit ^ 2, e.start, e.dir ^ 2};
            }
            // A narrow fold can force one leg to cross another leg of the same
            // net. Reserve the last pin so the first leg cannot turn on it.
            if (!i && penalty >= 0)
                used[penalty] = 3;
            bool success = leg(net.layer, e, candidate, hard);
            if (!i && penalty >= 0)
                used[penalty] = 0;
            if (!success) {
                ok = false;
                break;
            }
            if (i < int(net.lanes.size())) {
                if (!backwards)
                    candidate.insert(candidate.end(), net.lanes[i].begin(), net.lanes[i].end());
                else {
                    auto &lane = net.lanes[net.lanes.size() - 1 - i];
                    for (auto it = lane.rbegin(); it != lane.rend(); ++it)
                        candidate.push_back({it->at, it->z ^ 2, it->d ^ 2});
                }
            }
            for (int j = old; j < int(candidate.size()); j++) {
                auto [p, d, z] = candidate[j];
                const int mask = d == z ? 1 << (d & 1) : 3;
                if (used[p] & mask)
                    ok = false;
                used[p] |= mask;
            }
        }
        for (auto s : candidate)
            used[s.at] = 0;
        if (!ok || candidate.empty())
            return false;
        if (backwards) {
            std::reverse(candidate.begin(), candidate.end());
            for (auto &s : candidate)
                s = {s.at, s.z ^ 2, s.d ^ 2};
        }
        net.path = std::move(candidate);
        return true;
    }
    bool tryPath(Net &net, bool hard) {
        bool flip = net.legs.size() > 1 && (net.attempts % 2 == 0);
        if (attempt(net, hard, flip))
            return true;
        if (net.legs.size() < 2)
            return false;
        return attempt(net, hard, !flip) || attempt(net, hard, false, net.legs.back().end) ||
               attempt(net, hard, true, net.legs.front().start);
    }
    int errors(const Net &net) const {
        if (net.path.empty())
            return INF;
        int errors = 0;
        for (auto s : net.path)
            errors += layer[net.layer][s.at].excess() + int(crossBad(s.at));
        return errors;
    }
    // History prices discourage alternating between two saturated cuts.
    void price() {
        for (int i = 0; i < n; i++)
            for (int l = 0; l < 2; l++) {
                auto &t = layer[l][i];
                t.history += t.excess() * 13;
                if (crossBad(i)) {
                    if (l)
                        t.crossing += 17;
                    else
                        t.history += 8;
                }
            }
    }
    #include "polish.hpp"
    J solve() {
        std::vector<int> order(nets.size());
        std::iota(order.begin(), order.end(), 0);
        std::stable_sort(order.begin(), order.end(),
                         [&](int i, int j) { return nets[i].legs.size() > nets[j].legs.size(); });
        for (auto &net : nets)
            if (!net.original.empty()) {
                net.path = net.original;
                edit(net, 1);
            }
        std::vector<Path> best(nets.size());
        int maxRouted = -1, shortest = INF, initial = 0;
        // Preserve the best legal seed even if congestion repair later disrupts it.
        bool clean = true;
        int retained = 0, size = 0;
        for (auto &net : nets)
            if (!net.path.empty()) {
                if (errors(net))
                    clean = false;
                retained++;
                size += net.path.size();
            }
        if (clean) {
            maxRouted = retained;
            shortest = size;
            for (int i : order)
                best[i] = nets[i].path;
        }
        for (round = 0; round < maxRounds; round++) {
            if (round)
                std::shuffle(order.begin(), order.end(), rng);
            for (int i : order) {
                auto &net = nets[i];
                if (!net.path.empty() && !errors(net) && (round == 0 || round % 13 != 0))
                    continue;
                if (Clock::now() >= deadline)
                    break;
                if (net.attempts++)
                    ++reroutes;
                edit(net, -1);
                tryPath(net, false);
                edit(net, 1);
            }
            price();
            ++passes;
            // Retain an independent, strictly legal subset for the next repair.
            std::vector<int> active;
            for (int i : order)
                if (!nets[i].path.empty())
                    active.push_back(i);
            std::stable_sort(active.begin(), active.end(),
                             [&](int i, int j) { return nets[i].path.size() < nets[j].path.size(); });
            std::vector<std::pair<int, Path>> ripped;
            for (auto it = active.rbegin(); it != active.rend(); ++it) {
                Net &t = nets[*it];
                if (errors(t)) {
                    edit(t, -1);
                    ripped.emplace_back(*it, std::move(t.path));
                    t.path.clear();
                }
            }
            for (auto &[i, old] : ripped) {
                Net &t = nets[i];
                if (Clock::now() < deadline && tryPath(t, true))
                    edit(t, 1);
            }
            int count = 0, length = 0;
            for (const auto &t : nets)
                if (!t.path.empty()) {
                    count++;
                    length += int(t.path.size());
                }
            if (!round)
                initial = count;
            if (count > maxRouted || (count == maxRouted && length < shortest)) {
                maxRouted = count;
                shortest = length;
                for (int i : order)
                    best[i] = nets[i].path;
            }
            if (count == int(nets.size()) || Clock::now() >= deadline)
                break;
            for (auto &[i, old] : ripped)
                if (nets[i].path.empty()) {
                    nets[i].path = std::move(old);
                    edit(nets[i], 1);
                }
        }
        J output;
        output["paths"] = J(Json::objectValue);
        output["pending"] = J(Json::arrayValue);
        for (auto &net : nets)
            edit(net, -1);
        for (int i : order) {
            Net &net = nets[i];
            net.path = std::move(best[i]);
            if (net.path.empty()) {
                output["pending"].append(net.id);
                continue;
            }
            edit(net, 1);
            for (auto [k, d, z] : net.path) {
                J p(Json::arrayValue);
                for (auto v : {k % pitch - 1, k / pitch - 1, d, z})
                    p.append(v);
                output["paths"][net.id].append(p);
            }
        }
        int bridges = 0;
        for (int i = 0; i < n; i++) {
            for (int l = 0; l < 2; l++) {
                if (layer[l][i].excess() || crossBad(i))
                    throw std::runtime_error("illegal retained crossing");
                bridges += layer[l][i].bridge();
            }
        }
        output["initial"] = initial;
        output["rounds"] = passes;
        output["expanded"] = expanded;
        output["reroutes"] = reroutes;
        output["routed"] = maxRouted;
        output["bridges"] = bridges;
        return output;
    }
};
#include "joint.hpp"
} // namespace
J route(const J &input) {
    if(input.isMember("polish"))return Router(input).polish(input);
    if(input.isMember("joint"))return JointSearch(input).solve(input["joint"]);
    return Router(input).solve();
}
} // namespace ef
