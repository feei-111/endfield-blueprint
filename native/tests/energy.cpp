#include "model.hpp"
#include <stdexcept>
using namespace ef;
void expect(bool ok, const char *message) {
    if (!ok)
        throw std::runtime_error(message);
}
int main() {
    J doc;
    auto &e = doc["energy"];
    e["ticks"] = 2;
    e["capacityJ"] = 100000000;
    e["initialJ"] = 0;
    e["baseKW"] = 0;
    auto &p = e["phases"][0];
    p["cityKW"] = 3360;
    p["fieldKW"] = 520;
    p["endTick"] = 242;
    p["emergencyTicks"] = 2;
    auto &s = p["stations"][0];
    s["id"] = "generator";
    s["kW"] = 6400;
    s["durationTicks"] = 80;
    for (int n : {82, 162, 242})
        s["completed"].append(n);
    auto v = energy(doc);
    expect(v["pass"].asBool() && v["phases"][0]["emergencyJ"].asInt64() == 3880000, "first second");
    expect(v["phases"][0]["finalJ"].asInt64() == 100000000, "capacity clamp");
    p["emergencyTicks"] = 1;
    expect(energy(doc)["phases"][0]["outageTick"] == 2, "blackout after emergency");
    p["emergencyTicks"] = 2;
    s["kW"] = 3200;
    expect(!energy(doc)["pass"].asBool(), "a single medium battery is insufficient");
    s["kW"] = 6400;
    s["completed"][1] = 161;
    bool threw = false;
    try {
        energy(doc);
    } catch (const std::runtime_error &) {
        threw = true;
    }
    expect(threw, "overlapping fuel was credited");
    s["completed"][1] = 162;
    s["completed"][2] = 322;
    expect(!energy(doc)["pass"].asBool(), "lookahead must not hide a fuel gap");
    s["completed"][2] = 243;
    expect(energy(doc)["pass"].asBool(), "partial final burn");
    return 0;
}
