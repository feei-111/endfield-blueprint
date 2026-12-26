// Internal to routing.cpp. Joint search uses the same directional router,
// occupancy rules and crossing lanes as the final verification pass.
struct JointSearch {
    Router r;
    struct Part {
        Box body, power;
        std::string id;
        int rotation{}, dock = -1;
        bool fixed{}, bus{}, source{}, demand{}, free[2]{};
        std::vector<int> links;
    };
    struct Pose {
        Box b;
        int q;
    };
    struct Pin {
        int dev, k, dir, index=0;
    };
    std::vector<Part> dev;
    std::vector<Pose> poses, best;
    std::vector<Path> bestPaths;
    std::vector<std::array<Pin, 2>> pins;
    std::vector<std::vector<int>> groups;
    std::vector<std::array<Pin,2>> bestPins;
    std::vector<std::array<std::vector<Pin>,2>> alternatives;
    std::vector<std::array<std::vector<std::string>,2>> labels;
    std::vector<std::pair<int,int>> flexiblePins;
    int changes=0,chunkMoves=0;std::vector<int>targets;int boost=0;
    std::vector<int> parent, active, buses, docks, poles, users, body;
    std::vector<std::array<std::vector<int>, 2>> wires;
    std::vector<std::array<int, 2>> pinCount;
    std::vector<std::pair<int, int>> gas;
    std::vector<Box> fields;
    std::map<std::string, int> ids;
    bool flexible; bool dynamic=false;
    int accepted = 0, valid = 0, missingCost = 1500, busMoves = 0, tried = 0, repairs = 0, rerouted = 0;
    int rand(int n) { return int(r.rng() % unsigned(n)); }
    int group(int i) { return parent[i] == i ? i : parent[i] = group(parent[i]); }
    int at(int x, int y) const { return (y + 1) * r.pitch + x + 1; }
    Box board() const { return {0, 0, r.w, r.h}; }
    static bool touch(Box a, Box b) {
        return ((a.right() == b.x || b.right() == a.x) && a.y < b.bottom() && b.y < a.bottom()) ||
               ((a.bottom() == b.y || b.bottom() == a.y) && a.x < b.right() && b.x < a.right());
    }
    Box apply(int i, Box b) const {
        auto a = dev[i].body.turn(poses[i].q);
        return b.turn(poses[i].q).shift(poses[i].b.x - a.x, poses[i].b.y - a.y);
    }
    std::pair<int, int> pin(Pin p) const {
        auto b = apply(p.dev, {p.k % r.pitch - 1, p.k / r.pitch - 1, 1, 1});
        return {board().contains(b) ? at(b.x, b.y) : -1, (p.dir + poses[p.dev].q) % 4};
    }
    template <class F> void each(Box b, F call) const {
        for (int y = b.y; y < b.bottom(); y++)
            for (int x = b.x; x < b.right(); x++)
                call(at(x, y));
    }
    explicit JointSearch(const J &doc)
        : r(doc), body(r.n, -1), wires(r.n), pinCount(r.n),
          flexible(doc["joint"].get("flexBus", true).asBool()) {
        for (const auto &v : doc["devices"]) {
            int i = int(dev.size());
            Part p{};
            p.id = v["id"].asString();
            ids[p.id] = i;
            p.body = box(v["box"]);
            p.rotation = v["angle"].asInt() / 90;
            p.fixed = v["fixed"].asBool();
            p.demand = v["demand"].asBool();
            p.free[0] = v["beltFree"].asBool();
            p.free[1] = v["pipeFree"].asBool();
            if (v.isMember("power")) {
                p.power = box(v["power"]);
                poles.push_back(i);
            }
            if (p.demand)
                users.push_back(i);
            if (v["bus"].asBool()) {
                p.bus = true;
                p.source = v["source"].asBool();
                buses.push_back(i);
            }
            if (v.isMember("dock")) {
                p.dock = v["dock"].asInt();
                docks.push_back(i);
            }
            if (!flexible && (p.bus || p.dock >= 0))
                p.fixed = true;
            if (!board().contains(p.body))
                throw std::runtime_error("joint start outside");
            dev.push_back(p);
            poses.push_back({p.body, 0});
            parent.push_back(i);
            each(p.body, [&](int k) { body[k] = i; });
        }
        dynamic=doc["joint"].get("dynamic",false).asBool();
        auto id = [&](const J &v) { return ids.at(v.asString()); };
        auto join = [&](int a, int b) { parent[group(a)] = group(b); };
        for (auto &f : doc["formations"]) {
            fields.push_back(box(f["box"]));
            for (auto &e : f["emitters"])
                dev[id(e["id"])].fixed = true;
        }
        for (auto &pair : doc["joint"]["direct"])
            join(id(pair[0]), id(pair[1]));
        for (auto &v : doc["joint"]["gas"]) {
            int a = id(v["source"]), b = id(v["target"]);
            dev[a].fixed = true;
            gas.emplace_back(b, int(fields.size()));
            fields.push_back(box(v["area"]));
        }
        groups.resize(dev.size());
        for (int i = 0; i < int(dev.size()); i++)
            groups[group(i)].push_back(i);
        for (int i = 0; i < int(dev.size()); i++)
            if (!groups[i].empty() &&
                std::none_of(groups[i].begin(), groups[i].end(), [&](int t) { return dev[t].fixed; }))
                active.push_back(i);
        for (int j = 0; j < int(r.nets.size()); j++) {
            const auto &v = doc["edges"][j];
            auto &n = r.nets[j];
            int a = id(v["from"]), b = id(v["to"]);
            pins.push_back({Pin{a, n.legs.front().start, n.legs.front().dir},
                            Pin{b, n.legs.back().end, n.legs.back().exit}});
            alternatives.emplace_back();
            labels.emplace_back();
            for (int z=0;z<2;z++) {
                auto &list=alternatives.back()[z];
                auto &keys=labels.back()[z];
                for(const auto& q:v[z?"targets":"sources"]){
                    int x=q[0].asInt(),y=q[1].asInt();
                    if(x< -1||x>r.w||y< -1||y>r.h)throw std::runtime_error("bad socket");
                    list.push_back({z?b:a,at(x,y),q[2].asInt(),int(list.size())});
                    keys.push_back(q[3].asString());
                }
                if (!dynamic || dev[z?b:a].fixed) list.clear();
                if (list.size()>1) flexiblePins.emplace_back(j,z);
            }
            dev[a].links.push_back(j);
            if (b != a)
                dev[b].links.push_back(j);
            for (auto p : pins.back())
                pinCount[p.k][n.layer]++;
            n.path = n.original;
            stamp(j, 1);
            if (!n.path.empty() && r.errors(n))
                throw std::runtime_error("unverified input path");
        }
    }
    void stamp(int j, int sign) {
        auto &n = r.nets[j];
        r.edit(n, sign);
        for (auto p : n.path) {
            auto &v = wires[p.at][n.layer];
            if (sign == 1)
                v.push_back(j);
            else
                v.erase(std::find(v.begin(), v.end(), j));
        }
    }
    bool connected() const {
        std::vector<int> seen;
        for (int i : buses)
            if (dev[i].source)
                seen.push_back(i);
        for (size_t j = 0; j < seen.size(); j++)
            for (int i : buses)
                if (touch(poses[i].b, poses[seen[j]].b) &&
                    std::find(seen.begin(), seen.end(), i) == seen.end())
                    seen.push_back(i);
        if (seen.size() != buses.size())
            return false;
        for (int i : docks) {
            Box b = poses[i].b;
            switch ((dev[i].dock + poses[i].q) % 4) {
            case 0:
                b.y--;
                b.h = 1;
                break;
            case 1:
                b.x = b.right();
                b.w = 1;
                break;
            case 2:
                b.y = b.bottom();
                b.h = 1;
                break;
            default:
                b.x--;
                b.w = 1;
            }
            if (std::none_of(seen.begin(), seen.end(), [&](int j) { return poses[j].b.hits(b); }))
                return false;
        }
        return true;
    }
    bool supplied(const std::vector<int> &affected) const {
        for (auto [i, a] : gas)
            if (!fields[a].contains(poses[i].b))
                return false;
        bool pole = std::any_of(affected.begin(), affected.end(), [&](int i) { return dev[i].power.w; });
        for (int i : pole ? users : affected)
            if (dev[i].demand && std::none_of(poles.begin(), poles.end(),
                                              [&](int j) { return poses[i].b.hits(apply(j, dev[j].power)); }))
                return false;
        return true;
    }
    void mark(int i, int sign) {
        each(poses[i].b, [&](int k) {
            body[k] = sign > 0 ? i : -1;
            for (int l = 0; l < 2; l++)
                if (!dev[i].free[l])
                    r.layer[l][k].blocked = sign > 0;
        });
        for (int j : dev[i].links)
            for (auto p : pins[j])
                if (p.dev == i)
                    pinCount[pin(p).first][r.nets[j].layer] += sign;
    }
    void endpoints(int j) {
        auto &n = r.nets[j];
        std::tie(n.legs.front().start, n.legs.front().dir) = pin(pins[j][0]);
        std::tie(n.legs.back().end, n.legs.back().exit) = pin(pins[j][1]);
    }
    // Rebuild free-space labels periodically. They are a move-ranking hint only.
    std::array<std::vector<int>, 2> component;
    void rooms() {
        for (int l = 0; l < 2; l++) {
            auto &label = component[l];
            label.assign(r.n, -1);
            std::vector<int> todo;
            todo.reserve(r.n);
            for (int k = 0; k < r.n; k++) {
                if (label[k] != -1 || r.layer[l][k].blocked || (!l && r.zone[k]))
                    continue;
                todo.clear();
                todo.push_back(k);
                label[k] = k;
                for (int a = 0; a < int(todo.size()); a++)
                    for (int d : r.delta) {
                        int i = todo[a] + d;
                        if (label[i] != -1 || r.layer[l][i].blocked || (!l && r.zone[i]))
                            continue;
                        label[i] = k;
                        todo.push_back(i);
                    }
            }
        }
    }
    int partitions(const Net &net) const {
        int bad = 0;
        auto &label = component[net.layer];
        for (auto leg : net.legs) {
            int a = leg.start, b = leg.end;
            if (a < 0 || b < 0 || a >= r.n || b >= r.n)
                continue;
            if (label[a] >= 0 && label[b] >= 0 && label[a] != label[b])
                bad++;
        }
        return bad;
    }
    int cost(int j) const {
        auto &n = r.nets[j];
        if (n.path.empty()) {
            int dist = 0;
            for (auto leg : n.legs)
                dist += r.distance(leg.start, leg.end);
            return missingCost + dist * (dynamic?12:17) + partitions(n) * (dynamic?60:240) + (dynamic?targets[j]:0);
        }
        int t = 0;
        for (auto s : n.path)
            t += s.d != s.z;
        return int(n.path.size()) * 3 + t;
    }
    using Rating = std::pair<int, long long>;
    Rating score() const {
        Rating value{};
        for (auto &net : r.nets) {
            if (net.path.empty()) {
                ++value.first;
                for (auto leg : net.legs)
                    value.second += 5 * r.distance(leg.start, leg.end);
            } else
                value.second += 2 * net.path.size();
        }
        return value;
    }
    void checkpoint() {
        best = poses;bestPins=pins;
        bestPaths.clear();
        for (auto &n : r.nets)
            bestPaths.push_back(n.path);
    }
    std::vector<int> hot;
    int widthChecks = 0, swaps = 0, pushes = 0;
    // Periodically rebuild cut demand. Both endpoints and machines blocking the
    // worst frontiers get priority, without moving emitters or locked devices.
    // Relax only for a cost estimate. A blocked cell in this forecast may
    // suggest a move, but can never be accepted as part of a routed path.
    std::array<std::vector<int>, 2> demand;
    void predict() {
        for (auto &d : demand)
            d.assign(r.n, 0);
        std::vector<int> todo;
        for (int j = 0; j < int(r.nets.size()); j++)
            if (r.nets[j].path.empty())
                todo.push_back(j);
        std::shuffle(todo.begin(), todo.end(), r.rng);
        if (todo.size() > 14)
            todo.resize(14);
        std::vector<int> distance(r.n), pred(r.n);
        for (int j : todo) {
            auto &net = r.nets[j];
            int l = net.layer;
            for (auto &leg : net.legs) {
                int a = leg.start, b = leg.end;
                if (a < 0 || b < 0 || a >= r.n || b >= r.n || r.layer[l][a].blocked || r.layer[l][b].blocked)
                    continue;
                std::fill(distance.begin(), distance.end(), INF);
                distance[a] = 0;
                pred[a] = -1;
                std::priority_queue<Visit> queue;
                queue.push({0, 0, a});
                while (!queue.empty()) {
                    auto [f, g, k] = queue.top();
                    queue.pop();
                    if (g != distance[k])
                        continue;
                    if (k == b)
                        break;
                    for (int u : r.delta) {
                        int t = k + u;
                        if (t < 0 || t >= r.n || (!l && r.zone[t]))
                            continue;
                        auto &cell = r.layer[l][t];
                        int val = g + 3 + (cell.turns ? 13 : cell.load() ? 4 : 0) + demand[l][t] / 5;
                        if (cell.blocked) {
                            int i = body[t];
                            if (i < 0 || dev[i].fixed || dev[i].bus)
                                continue;
                            val += 20 + poses[i].b.w;
                        }
                        if (val >= distance[t])
                            continue;
                        distance[t] = val;
                        pred[t] = k;
                        queue.push({val + 3 * r.distance(t, b), val, t});
                    }
                }
                if (distance[b] == INF)
                    continue;
                for (int k = b; k >= 0; k = pred[k]) {
                    demand[l][k] += 18;
                    int i = body[k];
                    if (i >= 0 && r.layer[l][k].blocked) {
                        int g = group(i);
                        if (std::find(active.begin(), active.end(), g) != active.end())
                            hot.push_back(g);
                    }
                }
            }
        }
    }
    int penalty(int i, Box b) const {
        int p = 0;
        each(b, [&](int k) {
            for (int l = 0; l < 2; l++)
                if (!dev[i].free[l])
                    p += demand[l][k];
        });
        return p;
    }
    void focus() {
        ChannelCuts cuts(board());
        for (int i = 0; i < int(dev.size()); i++)
            cuts.mask(poses[i].b, dev[i].free[0], dev[i].free[1]);
        auto cell = [&](int k) { return Box{k % r.pitch - 1, k / r.pitch - 1, 1, 1}; };
        for (int i = 0; i < int(r.nets.size()); i++) {
            auto &net = r.nets[i];
            Box prev = cell(net.legs.front().start);
            for (auto &lane : net.lanes)
                for (auto p : lane) {
                    auto b = cell(p.at);
                    cuts.connect(i, net.layer, prev, b);
                    prev = b;
                }
            cuts.connect(i, net.layer, prev, cell(net.legs.back().end));
        }
        widthChecks++;
        J data;
        cuts.evaluate(&data);
        hot.clear();
        auto add = [&](int i) {
            if (i < 0)
                return;
            int g = group(i);
            if (std::find(active.begin(), active.end(), g) != active.end())
                hot.push_back(g);
        };
        int budget = 6;
        for (const auto &cut : data["cuts"]) {
            if (!--budget)
                break;
            for (auto &e : cut["edges"])
                for (auto p : pins.at(std::stoi(e.asString())))
                    add(p.dev);
            bool row = cut["axis"] == "y";
            int k = cut["after"].asInt();
            for (int i = 0; i < (row ? r.w : r.h); i++)
                for (int j : {k, k + 1})
                    add(body[row ? at(i, j) : at(j, i)]);
        }
    }
    // Retain every unaffected line. Moving a block only tears down its own links
    // and paths whose cells are about to become occupied.
    bool attempt(int gi, int x, int y, int q, double temp, bool carry, int peer = -1) {
        std::vector<int> moving = groups[gi];
        int lead = moving.front();
        auto start = poses[lead].b;
        bool bus = dev[lead].bus;
        bool chunk=false;
        // Grow a rigid connected neighbourhood before testing the destination.
        // Every zero-length pair moves together and anchors are never sampled.
        if(dynamic&&peer<0&&carry&&!bus&&rand(4)==0){
            int limit=2+rand(5);
            for(int a=0;a<int(moving.size())&&int(moving.size())<limit;a++){
                int i=moving[a];
                for(int j:dev[i].links){
                    int u=pins[j][pins[j][0].dev==i].dev;
                    if(r.nets[j].path.empty()||r.nets[j].path.size()>12||dev[u].bus||dev[u].dock>=0||
                       std::find(moving.begin(),moving.end(),u)!=moving.end()||rand(3)==0)continue;
                    int g=group(u);
                    if(std::any_of(groups[g].begin(),groups[g].end(),[&](int d){return dev[d].fixed||dev[d].bus||dev[d].dock>=0;}))continue;
                    moving.insert(moving.end(),groups[g].begin(),groups[g].end());chunk=true;
                }
            }
        }
        if (bus && carry)
            for (int i : docks)
                if (touch(start, poses[i].b)) {
                    if (dev[i].fixed || groups[group(i)].size() != 1)
                        return false;
                    moving.push_back(i);
                }
        auto a = start.turn(q);
        int dx = x - a.x, dy = y - a.y;
        if (q == 0 && dx == 0 && dy == 0)
            return false;
        for (int i : moving)
            if (!board().contains(poses[i].b.turn(q).shift(dx, dy)))
                return false;
        // A one-cell translation can push a short chain of neighbouring
        // parts. Never push an anchor, a dock or part of a direct connection.
        if (peer < 0 && !q && std::abs(dx) + std::abs(dy) == 1 && carry) {
            for (size_t a = 0; a < moving.size(); a++) {
                Box b = poses[moving[a]].b.shift(dx, dy);
                if (!board().contains(b))
                    return false;
                bool valid = true;
                each(b, [&](int k) {
                    int j = body[k];
                    if (j < 0 || std::find(moving.begin(), moving.end(), j) != moving.end())
                        return;
                    if (dev[j].fixed || dev[j].bus || dev[j].dock >= 0 || groups[group(j)].size() != 1 ||
                        moving.size() >= 10)
                        valid = false;
                    else
                        moving.push_back(j);
                });
                if (!valid)
                    return false;
            }
        }
        if (peer >= 0)
            moving.push_back(peer);
        std::vector<Pose> old;
        for (int i : moving) {
            mark(i, -1);
            old.push_back(poses[i]);
        }
        std::vector<int> jobs;
        auto add = [&](int j) {
            if (std::find(jobs.begin(), jobs.end(), j) == jobs.end())
                jobs.push_back(j);
        };
        bool ok = true;
        for (int i : moving) {
            auto &p = poses[i];
            if (i == peer)
                p = {start, (p.q + 4 - q) % 4};
            else
                p = {p.b.turn(q).shift(dx, dy), (p.q + q) % 4};
            each(p.b, [&](int k) {
                if (body[k] != -1 || r.zone[k] || (dev[i].free[1] && r.layer[1][k].bridge()))
                    ok = false;
                for (int l = 0; l < 2; l++)
                    if (!dev[i].free[l]) {
                        if (pinCount[k][l])
                            ok = false;
                        for (int j : wires[k][l])
                            add(j);
                    }
            });
            if (!ok)
                break;
            for (int j : dev[i].links)
                add(j);
        }
        std::vector<std::tuple<int,int,Pin>> changed;
        if(ok&&dynamic){
            std::vector<std::pair<int,int>> taken;
            for(int i:moving)for(int j:dev[i].links)for(int z:{0,1})if(pins[j][z].dev==i){
                int l=r.nets[j].layer;
                auto &choice=pins[j][z];
                auto usable=[&](Pin p){
                    int k=pin(p).first;if(k<0||r.layer[l][k].blocked)return false;
                    int t=pin(pins[j][1-z]).first;
                    if(pinCount[k][l]>(k==t))return false;
                    for(auto [q,job]:taken)if(q==2*k+l&&job!=j)return false;
                    for(int v:moving)if(!dev[v].free[l]&&poses[v].b.contains({k%r.pitch-1,k/r.pitch-1,1,1}))return false;
                    return true;
                };
                if(!usable(choice)||rand(8)==0){
                    auto &opts=alternatives[j][z];int best=std::numeric_limits<int>::max();Pin next=choice;
                    int target=pin(pins[j][1-z]).first;
                    if(r.nets[j].legs.size()>1)target=z?r.nets[j].legs.back().start:r.nets[j].legs.front().end;
                    for(Pin p:opts)if(usable(p)){
                        auto [k,d]=pin(p);
                        int v=r.distance(k,target)*3+int(wires[k][l].size())*9+rand(9);
                        if(v<best){best=v;next=p;}
                    }
                    if(next.index!=choice.index){changed.emplace_back(j,z,choice);choice=next;}
                }
                taken.emplace_back(2*pin(choice).first+l,j);
            }
        }
        if (ok)
            for (int i : moving)
                for (int j : dev[i].links)
                    for (auto p : pins[j])
                        if (p.dev == i) {
                            auto [k, z] = pin(p);
                            int l = r.nets[j].layer;
                            if (k < 0 || r.layer[l][k].blocked ||
                                (pinCount[k][l] > 0 &&
                                 k != pin(pins[j][p.dev == pins[j][0].dev ? 1 : 0]).first))
                                ok = false;
                        }
        if (ok && ((!bus && dev[lead].dock < 0) || connected()) && supplied(moving)) {
            for (int i : moving)
                mark(i, 1);
            // A carried dock must expose a legal exit, even on the inside of an
            // elbow.
            for (int j : jobs) {
                for (auto p : pins[j]) {
                    const int k = pin(p).first, l = r.nets[j].layer;
                    if (r.layer[l][k].blocked)
                        ok = false;
                    if (pinCount[k][l] > 1 && pin(pins[j][0]).first != pin(pins[j][1]).first)
                        ok = false;
                }
            }
            if (ok) {
                valid++;
                if (!r.nets.empty())
                    for (int a = 0; a < 3; a++) {
                        int j = rand(int(r.nets.size()));
                        if (r.nets[j].path.empty())
                            add(j);
                    }
                std::shuffle(jobs.begin(), jobs.end(), r.rng);
                if (tried % 7 == 0 && !jobs.empty()) {
                    // Release nearby occupied links to let a pending route
                    // cross a former turn before rebuilding the local bundle.
                    int target = jobs.front();
                    for (int j : jobs)
                        if (r.nets[j].path.empty()) {
                            target = j;
                            break;
                        }
                    if (r.nets[target].path.empty()) {
                        auto &net = r.nets[target];
                        for (int k : {net.legs.front().start, net.legs.back().end})
                            for (int t : r.delta)
                                for (int j : wires[k + t][net.layer])
                                    add(j);
                        std::swap(jobs.front(), *std::find(jobs.begin(), jobs.end(), target));
                    }
                }
                int delta = 0;
                for (int j = 0; j < int(moving.size()); j++) {
                    int i = moving[j];
                    delta += penalty(i, poses[i].b) - penalty(i, old[j].b);
                }
                std::vector<Path> before;
                for (int j : jobs) {
                    delta -= cost(j);
                    stamp(j, -1);
                    before.push_back(std::move(r.nets[j].path));
                    r.nets[j].path.clear();
                    endpoints(j);
                }
                for (int j : jobs) {
                    auto &n = r.nets[j];
                    rerouted++;
                    if (r.tryPath(n, true))
                        stamp(j, 1);
                    delta += cost(j);
                }
                if (delta <= 0 || std::generate_canonical<double, 32>(r.rng) < std::exp(-delta / temp)) {
                    accepted++;changes+=int(changed.size());chunkMoves+=chunk;
                    busMoves += bus;
                    swaps += peer >= 0;
                    pushes += peer < 0 && moving.size() > groups[gi].size();
                    return true;
                }
                for (int j : jobs)
                    stamp(j, -1);
                for (int j = 0; j < int(jobs.size()); j++) {
                    r.nets[jobs[j]].path = std::move(before[j]);
                    stamp(jobs[j], 1);
                }
            }
            for (int i : moving)
                mark(i, -1);
        }
        for(auto [j,z,p]:changed)pins[j][z]=p;
        for (int j = 0; j < int(moving.size()); j++)
            poses[moving[j]] = old[j];
        for (int i : moving) {
            mark(i, 1);
            for (int j : dev[i].links)
                endpoints(j);
        }
        return false;
    }
    bool socketChange(double temp) {
        auto [j,z]=flexiblePins[rand(int(flexiblePins.size()))];
        auto &net=r.nets[j];
        auto &opts=alternatives[j][z];
        auto proposed=opts[rand(int(opts.size()))];
        auto old=pins[j][z];
        if(proposed.index==old.index)return false;
        int k=pin(proposed).first,l=net.layer;
        if(k<0||r.layer[l][k].blocked)return false;
        int u=pin(old).first, v=pin(pins[j][1-z]).first;
        if(pinCount[k][l]>(v==k))return false;
        int was=cost(j);
        stamp(j,-1);auto path=std::move(net.path);net.path.clear();
        pins[j][z]=proposed;endpoints(j);
        if(r.tryPath(net,true))rerouted++;
        int delta=cost(j)-was;
        bool keep=delta<=0||std::generate_canonical<double,32>(r.rng)<std::exp(-delta/temp);
        if(keep){changes++;pinCount[u][l]--;pinCount[k][l]++;}
        else{pins[j][z]=old;endpoints(j);net.path=std::move(path);}
        stamp(j,1);return keep;
    }
    J solve(const J &cfg) {
        auto startTime = Clock::now();
        Rating initial = score(), low = initial;
        checkpoint();
        int rngClass = rand(4);
        targets.resize(r.nets.size());boost=dynamic?rand(3):0;
        if(dynamic)for(int j=0;j<int(r.nets.size());j++)if(r.nets[j].path.empty()&&rand(4)==0)targets[j]=650;

        int limit = cfg.get("iterations", 100000).asInt();
        if (!active.empty() && low.first)
            for (; tried < limit && Clock::now() < r.deadline; tried++) {
                if(dynamic&&tried%50000==49999){
                    for(int j=0;j<int(r.nets.size());j++)targets[j]=r.nets[j].path.empty()&&rand(3)==0?450:0;
                }
                if (tried % 8192 == 0) {
                    rooms();
                    focus();
                    predict();
                }
                if (tried % 384 == 0) {
                    for (int j = 0; j < int(r.nets.size()); j++)
                        if (r.nets[j].path.empty() && r.tryPath(r.nets[j], true)) {
                            stamp(j, 1);
                            repairs++;
                        }
                    if (score() < low) {
                        low = score();
                        checkpoint();
                    }
                    if (!low.first)
                        break;
                }
                int gi = active[rand(int(active.size()))], i = groups[gi][0];
                if (tried % 3 == 0 && !r.nets.empty()) {
                    for (int t = 0; t < 10; t++) {
                        int j = rand(int(r.nets.size()));
                        if (!r.nets[j].path.empty())
                            continue;
                        int g = group(pins[j][rand(2)].dev);
                        if (std::find(active.begin(), active.end(), g) != active.end()) {
                            gi = g;
                            i = groups[gi][0];
                            break;
                        }
                    }
                }
                if (!hot.empty() && tried % 5 == 1) {
                    gi = hot[rand(int(hot.size()))];
                    i = groups[gi][0];
                }
                auto b = poses[i].b;
                int q = rand(3) ? 0 : rand(4), rad = rand(5) ? 2 : 9;
                int x = b.x + rand(rad * 2 + 1) - rad, y = b.y + rand(rad * 2 + 1) - rad;
                if (dev[i].bus && rand(2)) {
                    int k = buses[rand(int(buses.size()))];
                    auto p = poses[k].b;
                    auto t = b.turn(q);
                    int side = rand(4);
                    if (side % 2) {
                        x = side == 1 ? p.right() : p.x - t.w;
                        y = p.y - t.h + 1 + rand(p.h + t.h - 1);
                    } else {
                        y = side ? p.bottom() : p.y - t.h;
                        x = p.x - t.w + 1 + rand(p.w + t.w - 1);
                    }
                } else if (rand(6) == 0) {
                    x = b.x;
                    y = b.y;
                    q = 1 + rand(3);
                }
                auto budget = std::chrono::duration<double>(r.deadline - startTime).count();
                double time =
                    std::chrono::duration<double>(Clock::now() - startTime).count() / std::max(.001, budget);
                double progress = std::max(time, double(tried) / limit);
                double temp = 2 + (12 + rngClass * 15) * std::pow(1 - progress, 2);
                missingCost = (dynamic?230:500) + int(1050 * progress * progress);
                if(dynamic){
                    double phase=1-progress;
                    temp=3+(25+rngClass*15)*phase*phase;
                    missingCost=boost*100+115+int(850*progress*progress*progress);
                }
                if (rand(3) == 0) {
                    q = 0;
                    int d = rand(4);
                    x = b.x + (d == 1) - (d == 3);
                    y = b.y + (d == 2) - (d == 0);
                }
                int peer = -1;
                // Relocate a free terminal near its peer or required projection
                // lane, even if several disconnected rooms separate them.
                if (!dev[i].links.empty() && rand(3) == 0) {
                    int j = dev[i].links[rand(int(dev[i].links.size()))];
                    auto &net = r.nets[j];
                    bool from = pins[j][0].dev == i;
                    if (net.path.empty()) {
                        auto leg = from ? net.legs.front() : net.legs.back();
                        auto dest = from ? leg.end : leg.start;
                        auto old = poses[i];
                        poses[i] = {Box{0, 0, b.turn(q).w, b.turn(q).h}, (old.q + q) % 4};
                        auto p = pins[j][!from];
                        auto pt = apply(i, {p.k % r.pitch - 1, p.k / r.pitch - 1, 1, 1});
                        poses[i] = old;
                        x = dest % r.pitch - 1 - pt.x + rand(7) - 3;
                        y = dest / r.pitch - 1 - pt.y + rand(7) - 3;
                    }
                }
                if(dynamic&&dev[i].dock>=0&&rand(3)==0&&!buses.empty()){
                    auto u=poses[buses[rand(int(buses.size()))]].b;
                    int d=rand(4);q=(d-dev[i].dock-poses[i].q+8)%4;
                    auto dim=b.turn(q);
                    if(d%2){x=d==1?u.x-dim.w:u.right();y=u.y+rand(u.h+2)-2;}
                    else{x=u.x+rand(u.w+2)-2;y=d?u.y-dim.h:u.bottom();}
                }
                if (groups[gi].size() == 1 && !dev[i].bus && rand(dynamic?3:4) == 0) {
                    for (int t = 0; t < 15; t++) {
                        int gj = active[rand(int(active.size()))];
                        if (gi == gj || groups[gj].size() != 1)
                            continue;
                        int j = groups[gj][0];
                        auto z = poses[j].b;
                        if (dev[j].bus || (dev[i].dock >= 0) != (dev[j].dock >= 0) || z.area() != b.area())
                            continue;
                        if (b.w == z.w)
                            q = rand(2) * 2;
                        else if (b.w == z.h)
                            q = 1 + rand(2) * 2;
                        else
                            continue;
                        if (dev[i].dock >= 0)
                            q = (dev[j].dock + poses[j].q + 8 - dev[i].dock - poses[i].q) % 4;
                        if (b.turn(q).w != z.w)
                            continue;
                        peer = j;
                        x = z.x;
                        y = z.y;
                        break;
                    }
                }
                bool success=(!flexiblePins.empty()&&tried%7==0)?socketChange(temp):attempt(gi,x,y,q,temp,rand(2),peer);
                if (success && score() < low) {
                    low = score();
                    checkpoint();
                }
            }
        J out;
        out["portMoves"]=changes;out["chunkMoves"]=chunkMoves;
        out["ports"]=J(Json::objectValue);
        for(int j=0;j<int(bestPins.size());j++)if(bestPins[j][0].index||bestPins[j][1].index){
            for(int z=0;z<2;z++){
                const auto& names=labels[j][z];
                if(names.empty())throw std::runtime_error("missing socket labels");
                out["ports"][r.nets[j].id].append(names.at(bestPins[j][z].index));
            }
        }
        out["iterations"] = tried;
        out["valid"] = valid;
        out["swaps"] = swaps;
        out["pushes"] = pushes;
        out["cutChecks"] = widthChecks;
        out["accepted"] = accepted;
        out["busMoves"] = busMoves;
        out["rerouted"] = rerouted;
        out["repairs"] = repairs;
        out["initialMissing"] = initial.first;
        out["missing"] = low.first;
        out["estimate"]=Json::Int64(low.second);
        out["paths"] = J(Json::objectValue);
        for (int i = 0; i < int(best.size()); i++) {
            auto &p = out["poses"][dev[i].id];
            p["x"] = best[i].b.x;
            p["y"] = best[i].b.y;
            p["rotation"] = 90 * ((dev[i].rotation + best[i].q) % 4);
        }
        for (int j = 0; j < int(bestPaths.size()); j++)
            for (auto s : bestPaths[j]) {
                J p(Json::arrayValue);
                for (int v : {s.at % r.pitch - 1, s.at / r.pitch - 1, s.d, s.z})
                    p.append(v);
                out["paths"][r.nets[j].id].append(p);
            }
        return out;
    }
};
