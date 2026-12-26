#include "model.hpp"
#include <cstdint>
#include <set>
namespace ef {
// Piecewise-constant electrical dispatch. Only observed fuel completions can
// certify an interval. Charge is in joules and carries over between stages.
J energy(const J &input) {
    const auto &e = input["energy"];
    auto ticks = e["ticks"].asInt();
    auto cap = e["capacityJ"].asInt64(), charge = e["initialJ"].asInt64();
    auto idle = e["baseKW"].asInt();
    if ((ticks != 2 && ticks != 4) || cap <= 0 || cap > 1000000000000LL || charge < 0 || charge > cap ||
        idle < 0 || idle > 1000000 || !e["phases"].isArray() || e["phases"].empty())
        throw std::runtime_error("bad grid settings");
    J out;
    out["pass"] = true;
    for (const auto &p : e["phases"]) {
        int city = p["cityKW"].asInt(), field = p["fieldKW"].asInt(), end = p["endTick"].asInt();
        if (city < 0 || field < 0 || city > 1000000 || field > 1000000 || end < 1 || end > 100000000 ||
            !p["stations"].isArray() || p["stations"].size() > 1024)
            throw std::runtime_error("bad electrical load");
        std::map<int, int> events{{0, 0}, {end, 0}};
        const int emergency = p.get("emergencyTicks", 0).asInt();
        if (emergency < 0 || emergency > end)
            throw std::runtime_error("invalid emergency window");
        events[emergency] += 0;
        std::set<std::string> names;
        for (const auto &s : p["stations"]) {
            const int kw = s["kW"].asInt(), len = s["durationTicks"].asInt();
            if (!names.insert(s["id"].asString()).second || kw <= 0 || kw > 1000000 || len < 1 ||
                len > 1000000 || !s["completed"].isArray())
                throw std::runtime_error("bad generator trace");
            int previous = 0;
            for (auto &q : s["completed"]) {
                int t = q.asInt();
                if (!q.isInt() || t < previous + len || t > end + len)
                    throw std::runtime_error("overlapping or unordered burns");
                int a = t - len, b = std::min(t, end);
                previous = t;
                if (a < b) {
                    events[a] += kw;
                    events[b] -= kw;
                }
            }
        }
        J row;
        row["name"] = p["name"];
        row["initialJ"] = charge;
        row["loadKW"] = city + field;
        row["fieldKW"] = field;
        row["cityKW"] = city;
        int last = 0, power = idle, first = -1, peak = 0;
        Json::Int64 low = charge;
        Json::Int64 emergencyJ = 0;
        for (auto [t, d] : events) {
            if (t > last) {
                auto perTick = Json::Int64(power - city - field) * (1000 / ticks);
                if (last < emergency && perTick < 0) {
                    emergencyJ -= perTick * (t - last);
                    perTick = 0;
                }
                if (perTick < 0 && charge < (-perTick) * (t - last) && first < 0)
                    first = last + int(charge / (-perTick)) + 1;
                charge = std::clamp<Json::Int64>(charge + perTick * (t - last), 0, cap);
                low = std::min(low, charge);
                peak = std::max(peak, power);
            }
            last = t;
            power += d;
        }
        row["emergencyJ"] = emergencyJ;
        row["minimumJ"] = low;
        row["finalJ"] = charge;
        row["peakKW"] = peak;
        if (first >= 0) {
            row["outageTick"] = first;
            out["pass"] = false;
        }
        out["phases"].append(row);
    }
    return out;
}
} // namespace ef
