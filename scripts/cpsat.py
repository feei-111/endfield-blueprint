"""给固定物流图求解短路径与设备共同占用的最小矩形。"""
import json
import sys
import time

try:
    from ortools.sat.python import cp_model as cp
except ImportError as exc:
    print(json.dumps({"status": "unavailable", "reason": str(exc)}))
    sys.exit(0)


def solve(job):
    m = cp.CpModel()
    integer = lambda lo, hi: m.new_int_var(lo, hi, "")
    boolean = lambda: m.new_bool_var("")
    max_w, max_h = job["size"]
    width, height = integer(1, max_w), integer(1, max_h)
    area = integer(1, min(job["ceiling"], max_w * max_h))
    m.add_multiplication_equality(area, [width, height])
    nodes, edges = job["nodes"], job["edges"]
    lower = sum(n["size"][0][0] * n["size"][0][1] for n in nodes)
    m.add(area >= lower + max(sum(e["kind"] == k for e in edges) for k in ("belt", "pipe")))
    layers = {"belt": ([], []), "pipe": ([], [])}
    sources, posts, coords = [], [], []

    for node in nodes:
        x, y, r = integer(0, max_w - 1), integer(0, max_h - 1), integer(0, 3)
        w, h = integer(1, max_w), integer(1, max_h)
        right, bottom = integer(1, max_w), integer(1, max_h)
        m.add_allowed_assignments([r, w, h], [(i, *s) for i, s in enumerate(node["size"])])
        ix, iy = m.new_interval_var(x, w, right, ""), m.new_interval_var(y, h, bottom, "")
        m.add(right <= width)
        m.add(bottom <= height)
        for xs, ys in layers.values():
            xs.append(ix)
            ys.append(iy)
        coords.append((x, y, r, right, bottom))
        if "fixed" in node:
            for var, val in zip((x, y, r), node["fixed"]):
                m.add(var == val)
        if "region" in node:
            left, top, rw, rh = node["region"]
            m.add(x >= left)
            m.add(y >= top)
            m.add(right <= left + rw)
            m.add(bottom <= top + rh)
        if node["warehouse"]:
            m.add(r == 0)
            m.add(y == 0)
            sources.append(x)
        if node.get("range"):
            if "fixed" not in node:
                m.add(r == 0)
            rect = node["range"]
            posts.append((x + rect["x"], y + rect["y"], rect["width"], rect["height"]))
        if "hint" in node:
            for var, val in zip((x, y, r), node["hint"]):
                if val < (max_w if var is x else max_h if var is y else 4):
                    m.add_hint(var, val)
    if sources:
        span = sum(n["size"][0][0] for n in nodes if n["warehouse"])
        m.add(width >= span)
        if job["warehouse"] != "any":
            start = integer(0, max_w)
            for x in sources:
                m.add(x >= start)
                m.add(x + 3 <= start + span)
            if job["warehouse"] == "full-side":
                m.add(width == span)

    # 供电范围只需与设备相交。覆盖见证无需等价反推，真实引擎还会逐台检查。
    for node, (x, y, _, right, bottom) in zip(nodes, coords):
        if node["powered"]:
            covers = []
            for px, py, pw, ph in posts:
                used = boolean()
                covers.append(used)
                for expr in (x < px + pw, y < py + ph, right > px, bottom > py):
                    m.add(expr).only_enforce_if(used)
            m.add_bool_or(covers)
    for a, b in ([] if job.get("editing") else zip(posts, posts[1:])):
        m.add(a[0] <= b[0])
    if gas := job.get("gas"):
        sx, sy = coords[gas["index"]][:2]
        rect = gas["range"]
        left, top = sx + rect["x"], sy + rect["y"]
        for i in gas["inside"]:
            x, y, _, right, bottom = coords[i]
            m.add(x >= left)
            m.add(y >= top)
            m.add(right <= left + rect["width"])
            m.add(bottom <= top + rect["height"])

    def endpoint(index, ports):
        x, y, rot, _, _ = coords[index]
        dx = integer(min(p[1] for p in ports), max(p[1] for p in ports))
        dy = integer(min(p[2] for p in ports), max(p[2] for p in ports))
        direction = integer(0, 3)
        m.add_allowed_assignments([rot, dx, dy, direction], ports)
        return x + dx, y + dy, direction

    # 每条物流线的首尾必须在对应端口外一格。停步保持当前位置，
    # 余下占位区间全部失活，禁止掉头和同层穿插；两种物流可正交跨层。
    moves = [(d, d, 0, 0, 0) for d in range(4)]
    for d in range(4):
        for z, (dx, dy) in enumerate(((0, -1), (1, 0), (0, 1), (-1, 0))):
            if z != (d ^ 2):
                moves.append((d, z, dx, dy, 1))
    paths, lengths = [], []
    for edge in edges:
        xs, ys = layers[edge["kind"]]
        sx, sy, d = endpoint(edge["source"], edge["out"])
        tx, ty, z = endpoint(edge["target"], edge["in"])
        x, y = integer(0, max_w - 1), integer(0, max_h - 1)
        m.add(x == sx)
        m.add(y == sy)
        m.add(x < width)
        m.add(y < height)
        xs.append(m.new_fixed_size_interval_var(x, 1, ""))
        ys.append(m.new_fixed_size_interval_var(y, 1, ""))
        if edge.get("valve"):
            layers["belt"][0].append(xs[-1])
            layers["belt"][1].append(ys[-1])
        path = [(x, y, d, 1)]
        for _ in range(1, job["maxPath"]):
            go, dx, dy, after = boolean(), integer(-1, 1), integer(-1, 1), integer(0, 3)
            m.add(go <= path[-1][3])
            m.add_allowed_assignments([d, after, dx, dy, go], moves)
            if len(path) == 1 and edge.get("valve"):
                m.add(d == after)
            nx, ny = integer(0, max_w - 1), integer(0, max_h - 1)
            m.add(nx == x + dx)
            m.add(ny == y + dy)
            m.add(nx < width)
            m.add(ny < height)
            xs.append(m.new_optional_fixed_size_interval_var(nx, 1, go, ""))
            ys.append(m.new_optional_fixed_size_interval_var(ny, 1, go, ""))
            x, y, d = nx, ny, after
            lengths.append(go)
            path.append((x, y, d, go))
        m.add(x == tx)
        m.add(y == ty)
        m.add_forbidden_assignments([d, z], [(i, i ^ 2) for i in range(4)])
        if edge.get("valve"):
            m.add(d == z).only_enforce_if(path[1][3].Not())
        paths.append((path, z))

    for xs, ys in layers.values():
        if len(xs) > len(nodes):
            m.add_no_overlap_2d(xs, ys)
    m.minimize(area * (len(lengths) + 1) + sum(lengths))
    solver = cp.CpSolver()
    solver.parameters.num_search_workers = 1
    solver.parameters.random_seed = job["variant"] % (2**31 - 1)
    remaining = job["deadline"] / 1000 - time.time() - 0.045
    if remaining <= 0:
        return {"status": "timeout"}
    solver.parameters.max_time_in_seconds = min(job["seconds"], remaining)
    result = solver.solve(m)
    report = {"status": solver.status_name(result), "branches": solver.num_branches,
              "solveMs": round(solver.wall_time * 1000)}
    if result in (cp.OPTIMAL, cp.FEASIBLE):
        get = solver.value
        report["size"] = [get(width), get(height)]
        report["poses"] = [[get(x), get(y), get(r)*90] for x, y, r, _, _ in coords]
        report["paths"] = []
        for path, z in paths:
            cells = [[get(x), get(y), get(d)] for x, y, d, active in path if get(active)]
            for i, cell in enumerate(cells):
                cell.append(cells[i + 1][2] if i + 1 < len(cells) else get(z))
            report["paths"].append(cells)
    return report


print(json.dumps(solve(json.load(sys.stdin))))
