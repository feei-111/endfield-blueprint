#include "capacity.hpp"
#include "model.hpp"
#include <iostream>
namespace ef {
// Negative coordinates count towards original occupancy. The strict board is checked separately.
J audit(const J &input) {
    Box board{0, 0, input["board"][0].asInt(), input["board"][1].asInt()}, bounds;
    if (board.w < 1 || board.h < 1 || board.w > MaxSide || board.h > MaxSide)
        throw std::runtime_error("bad board");
    for (auto key : {"devices", "tracks"})
        for (const auto &e : input[key])
            bounds.include(box(e["box"]));
    Plane seen(bounds.w, bounds.h), freeBoard(board.w, board.h);
    std::map<std::string, Plane> layers;
    for (auto key : {"device", "belt", "pipe", "bridge", "power", "gas", "formation", "locked", "reserved"})
        layers.try_emplace(key, bounds.w, bounds.h);
    auto paint = [&](std::string k, Box b) { layers.at(k).set(b.shift(-bounds.x, -bounds.y)); };
    J out, invalid(Json::arrayValue), duplicates(Json::arrayValue);
    for (auto key : {"devices", "tracks"})
        for (const auto &e : input[key]) {
            Box b = box(e["box"]), local = b.shift(-bounds.x, -bounds.y);
            auto layer = e["layer"].asString();
            if (layers.at(layer).hit(local))
                duplicates.append(e["id"]);
            paint(layer, b);
            seen.set(local);
            freeBoard.set(b);
            if (!board.contains(b))
                invalid.append(e["id"]);
            if (e["locked"].asBool())
                paint("locked", b);
            if (e["bridge"].asBool())
                paint("bridge", b);
            for (auto range : {"gas", "power"})
                if (!e[range].isNull())
                    paint(range, box(e[range]));
        }
    for (const auto &f : input["formations"])
        paint("formation", box(f["box"]));
    for (const auto &l : input["edges"])
        if (!l["cells"].empty()) {
            paint("reserved", cell(l["fromCell"]));
            paint("reserved", cell(l["toCell"]));
        }
    int total = 0;
    for (auto k : {"device", "belt", "pipe"})
        total += layers.at(k).count();
    for (auto &[key, p] : layers)
        out["layers"][key] = p.count();
    out["occupied"] = seen.count();
    out["overlap"] = total - seen.count();
    out["inside"] = freeBoard.count();
    out["largestFree"] = json(freeBoard.largestFree());
    out["bounds"] = json(bounds);
    out["outside"] = invalid;
    out["sameLayerOverlap"] = duplicates;
    out["entities"] = input["devices"].size() + input["tracks"].size();
    out["nodes"] = input["devices"].size();
    out["edges"] = input["edges"].size();
    return out;
}
} // namespace ef
int main() {
    Json::Value res;
    int code = 0;
    try {
        auto begin = ef::Clock::now();
        Json::Value doc;
        Json::CharReaderBuilder reader;
        reader["rejectDupKeys"] = true;
        std::string err;
        if (!Json::parseFromStream(reader, std::cin, &doc, &err))
            throw std::runtime_error(err);
        if (doc["version"].asInt() != 1 ||
            (!doc.isMember("energy") && (!doc["devices"].isArray() || doc["devices"].empty())))
            throw std::runtime_error("invalid network v1");
        res["version"] = 1;
        if (doc.isMember("energy"))
            res["grid"] = ef::energy(doc);
        else if (doc.isMember("routing")) {
            res["capacity"] = ef::widthCheck(doc);
            if (!doc["routing"]["inspectWidth"].asBool() &&
                (res["capacity"]["feasible"].asBool() || doc["routing"]["partial"].asBool()))
                res["routing"] = ef::route(doc);
        } else {
            res["input"] = ef::audit(doc);
            if (!res["input"]["sameLayerOverlap"].empty())
                throw std::runtime_error("source has same-layer collisions");
            if (!doc["inspectOnly"].asBool())
                res["solution"] = ef::place(doc);
        }
        res["ms"] = std::chrono::duration_cast<std::chrono::milliseconds>(ef::Clock::now() - begin).count();
    } catch (const std::exception &e) {
        res["error"] = e.what();
        code = 1;
    }
    Json::StreamWriterBuilder w;
    w["indentation"] = "";
    w["emitUTF8"] = true;
    std::cout << Json::writeString(w, res) << '\n';
    return code;
}
