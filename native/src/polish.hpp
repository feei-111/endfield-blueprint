// Included inside Router. Work from complete nets, retain all fixed paths and
// preserve each projection group and its lanes. A lane may also run in reverse.
J polish(const J &doc) {
    const auto &cfg=doc["polish"];
    const bool shorter=cfg.get("shorter",false).asBool();
    const bool simple=cfg.get("simple",false).asBool();
    int rounds=cfg.get("iterations",15000).asInt();
    auto pick=[&](int count){return int(rng()%unsigned(count));};
    struct Option { int k,d; std::string label; };
    struct Choice { int source, out=0, in=0, channel; bool reverse=false; };
    struct Job {
        std::vector<Option> out,in;
        std::vector<int> lanes,sources,sinks,nearby;
        Choice selected;
    };
    int count=int(nets.size());
    std::vector<Job> jobs(count);
    std::vector<int> active,focus;
    auto socket=[&](const J &row){
        int d=row[2].asInt();
        if(d<0||d>3)throw std::runtime_error("invalid port rotation");
        return Option{position(row),d,row[3].asString()};
    };
    for(int i=0;i<count;++i){
        auto &net=nets[i]; const auto &e=doc["edges"][i];
        auto &a=jobs[i];a.selected={i,0,0,i};
        for(const auto &v:e["outs"]) a.out.push_back(socket(v));
        for(const auto &v:e["ins"]) a.in.push_back(socket(v));
        if(net.original.empty()||a.out.empty()||a.in.empty())throw std::runtime_error("polish needs complete paths");
        net.path=net.original;edit(net,1);
        if(!e["fixed"].asBool()){
            active.push_back(i);
            if(net.path.size()>=8)focus.push_back(i);
        }
    }
    for(const auto &net:nets)if(errors(net))throw std::runtime_error("invalid original crossover");
    for(int i:active)for(int j:active){
        if(i==j||nets[i].layer!=nets[j].layer)continue;
        auto &a=doc["edges"][i],&b=doc["edges"][j];
        if(!a["laneGroup"].isNull()&&a["laneGroup"]==b["laneGroup"]&&nets[i].lanes.size()==1&&nets[j].lanes.size()==1)
            jobs[i].lanes.push_back(j);
        if(!a["sourceGroup"].isNull()&&a["sourceGroup"]==b["sourceGroup"])jobs[i].sources.push_back(j);
        if(a["sink"]==b["sink"]&&jobs[i].in.size()>1&&jobs[i].in.size()==jobs[j].in.size()&&
           std::all_of(jobs[i].in.begin(),jobs[i].in.end(),[&](auto &p){
             return std::any_of(jobs[j].in.begin(),jobs[j].in.end(),[&](auto &q){return q.label==p.label;});}))
            jobs[i].sinks.push_back(j);
        if(distance(nets[i].path.front().at,nets[j].path.front().at)<14||
           distance(nets[i].path.back().at,nets[j].path.back().at)<14)jobs[i].nearby.push_back(j);
    }
    // Continuous bridges, bends, repeated cells and excess distance cost
    // more clicks. Solid bridges also consume a full regional device slot.
    std::vector<int> seen(n);
    int stamp=0;
    auto score=[&](){
        int value=0;
        for(const auto &net:nets){
            ++stamp;bool last=false;
            value+=2*int(net.path.size());
            if(shorter)value+=22*(int(net.path.size())-1-distance(net.path.front().at,net.path.back().at));
            else if(simple)value+=4*(int(net.path.size())-1-distance(net.path.front().at,net.path.back().at));
            for(auto s:net.path){
                bool bridge=layer[net.layer][s.at].bridge();
                value+=(simple?18:9)*(s.d!=s.z)+(bridge?(net.layer?8:(simple?62:52)):0)+14*(bridge&&last)+215*(seen[s.at]==stamp);
                seen[s.at]=stamp;last=bridge;
            }
        }
        return value;
    };
    auto reconnect=[&](int i){
        auto &net=nets[i];auto u=jobs[i].selected;
        auto &a=jobs[u.source].out[u.out],&b=jobs[i].in[u.in];
        net.legs.front().start=a.k;net.legs.front().dir=a.d;
        net.legs.back().end=b.k;net.legs.back().exit=b.d;
    };
    auto swapLane=[&](int i,int j){
        auto &a=nets[i],&b=nets[j];
        std::swap(a.lanes,b.lanes);
        std::swap(a.legs[0].end,b.legs[0].end);
        std::swap(a.legs[0].exit,b.legs[0].exit);
        std::swap(a.legs[1].start,b.legs[1].start);
        std::swap(a.legs[1].dir,b.legs[1].dir);
        std::swap(jobs[i].selected.channel,jobs[j].selected.channel);
        std::swap(jobs[i].selected.reverse,jobs[j].selected.reverse);
    };
    auto flipLane=[&](int i){
        auto &a=nets[i];
        auto &lane=a.lanes.front();
        std::reverse(lane.begin(),lane.end());
        for(auto &p:lane)p={p.at,p.z^2,p.d^2};
        std::swap(a.legs[0].end,a.legs[1].start);
        std::swap(a.legs[0].exit,a.legs[1].dir);
        a.legs[0].exit^=2;a.legs[1].dir^=2;
        jobs[i].selected.reverse=!jobs[i].selected.reverse;
    };
    auto best=nets;std::vector<Choice> pins;
    auto checkpoint=[&](){best=nets;pins.clear();for(auto &j:jobs)pins.push_back(j.selected);};
    checkpoint();
    int initial=score(),lowest=initial,current=initial,steps=0;
    for(;steps<rounds&&!active.empty()&&Clock::now()<deadline;++steps){
        auto &pool=!focus.empty()&&pick(4)?focus:active;
        int i=pool[pick(int(pool.size()))];
        std::vector<int> work={i};int lane=-1;
        auto &a=jobs[i];
        std::vector<Choice> old;
        auto add=[&](int t){if(std::find(work.begin(),work.end(),t)==work.end())work.push_back(t);};
        if(!a.lanes.empty()&&pick(3)==0){lane=a.lanes[pick(int(a.lanes.size()))];add(lane);}
        int other=-1,sink=-1;
        if(!a.sinks.empty()&&pick(3)==0){sink=a.sinks[pick(int(a.sinks.size()))];add(sink);}
        if(!a.sources.empty()&&pick(4)==0){other=a.sources[pick(int(a.sources.size()))];add(other);}
        if(!a.nearby.empty()&&pick(2))for(int j=pick(4);j>0;--j)add(a.nearby[pick(int(a.nearby.size()))]);
        std::shuffle(work.begin(),work.end(),rng);
        std::vector<Path> save;
        for(int j:work){
            edit(nets[j],-1);save.push_back(std::move(nets[j].path));nets[j].path.clear();
            old.push_back(jobs[j].selected);
        }
        if(sink>=0){
            auto index=[&](int v,int u){
                auto &opts=jobs[v].in;
                int k=jobs[u].in[jobs[u].selected.in].k;
                return int(std::find_if(opts.begin(),opts.end(),[&](auto &q){return q.k==k;})-opts.begin());
            };
            int to=index(i,sink);
            jobs[sink].selected.in=index(sink,i);
            a.selected.in=to;
        }
        if(lane>=0)swapLane(i,lane);
        bool flip=nets[i].lanes.size()==1&&pick(4)==0;
        if(flip)flipLane(i);
        if(other>=0)std::swap(a.selected.source,jobs[other].selected.source);
        int routed=0;crossPrice=pick(3)?70:10;turnPrice=shorter?10:(simple?20:2);
        for(int j:work){
            auto &p=jobs[j].selected;
            if(sink<0&&pick(4)==0)p.in=pick(int(jobs[j].in.size()));
            if(pick(3)==0||p.out>=int(jobs[p.source].out.size()))p.out=pick(int(jobs[p.source].out.size()));
            reconnect(j);
            auto &net=nets[j];net.attempts=pick(2);
            if(!tryPath(net,true))break;
            edit(net,1);++routed;
            if(errors(net)){edit(net,-1);--routed;break;}
        }
        if(routed==int(work.size())){
            int next=score();double temp=1.+80.*std::pow(1.-double(steps)/rounds,2);
            if(next<=current||std::generate_canonical<double,32>(rng)<std::exp((current-next)/temp)){
                current=next;
                if(next<lowest){lowest=next;checkpoint();}
                continue;
            }
        }
        for(int j=0;j<routed;j++)edit(nets[work[j]],-1);
        if(flip)flipLane(i);
        if(lane>=0)swapLane(i,lane);
        for(size_t k=0;k<work.size();k++){
            int j=work[k];jobs[j].selected=old[k];reconnect(j);
            nets[j].path=std::move(save[k]);edit(nets[j],1);
        }
    }
    J out;out["initial"]=initial;out["score"]=lowest;out["iterations"]=steps;
    for(int i=0;i<count;i++){
        auto &net=best[i];auto &u=pins[i];auto &q=out["edits"][net.id];
        q["reverse"]=u.reverse;q["source"]=nets[u.source].id;q["lane"]=nets[u.channel].id;
        q["out"]=jobs[u.source].out[u.out].label;q["in"]=jobs[i].in[u.in].label;
        for(auto [k,d,z]:net.path){
            J v; for(int x:{k%pitch-1,k/pitch-1,d,z})v.append(x);
            q["path"].append(v);
        }
    }
    return out;
}
