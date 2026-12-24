---
name: endfield-blueprint
description: 为《明日方舟：终末地》四号谷地、武陵的集成工业设计产线。按物品、每分钟产量、外供与占地要求生成 IndustrialPlanner 原生蓝图、AKE 交换文件和施工图，运行物流仿真、复测已有成果。支持已有蓝图的交互编辑、锁定、局部重排、端口流量诊断、迭代压缩和多方案比较。适用于终末地基建蓝图的生成、改造、排障和验收。
---

# 终末地基建蓝图

把需求转换为可运行的蓝图文件。用自带的 Node.js 22+ 脚本执行规划、布线和验证。通用搜索、局部重排和仿真可离线运行，无需安装依赖。可选 WebGPU 用于批量摆位，Python OR-Tools 用于 CP-SAT 约束求解。以下 `$BP` 指本文件同目录下的 `scripts/blueprint.mjs` 绝对路径，成果写到用户工作目录。

## 从目标生成

- 单目标可直接执行 `node "$BP" make 紫晶零件 30 ./紫晶零件`。数字单位为个/分钟，含义为最低产量。没有指定产量时，从 `find` 的配方和 `plan` 的结果选择一台末级设备的额定节拍，交付时说明选择。不要把产量下限当成精确限速。
- 名称不明确时用 `node "$BP" find 零件`。支持中文全名、英文全名或物品 ID。用 `node "$BP" bases` 查基地。未指定基地时优先四号谷地协议核心区，按设备白名单和流体需求选武陵。明确指定的地区必须保留。
- 多产物、外供、设备数量、尺寸、功耗或配方要求，按 [输入和验收](references/usage.md) 编写 JSON。执行 `node "$BP" plan 需求.json` 核对生产边界和环境消耗，再执行 `node "$BP" make 需求.json 输出目录`。配方表不完整时先指出具体缺项。
- 将“恰好”“不能多也不能少”写入 `exactCounts`。无额外暗管时显式列全出入口，参考 [四核息壤规格](references/four-ovens.json)。用报告的 counts 核对设备，streams 核对每个暗管出口流量。普通请求默认 auto，追求最快可用方案用 first，明确要求尽量小用 compact。
- 默认识别重复生产结构，并在输出目录旁的 `.endfield-modules` 记录已验收成果的相对路径。复用时仍会按新约束重新仿真。做独立对照用 `library: false`。要求 GPU 时设置 `gpu: "on"`，检查 `search.gpu.evaluations` 和回退原因。仅在实际计数大于零时报告使用了 GPU，详见[搜索与复用](references/usage.md#搜索与复用)。
- 继续压缩已有成果用 `node "$BP" refine 原目录 新目录 8`。原图会先复验并保留为候选。没有更好的方案时报告维持原图。refine 读取带 replay.json 的目录。外部图和需要锁定的改造走下方编辑流程。
- `compact` 和 `refine` 自动尝试局部重排与 CP-SAT。场地很紧又没有首解时可设 `cpSat: "on"`。检查 `search.method`、`search.lns` 和 `search.cpSat`，只把求解器最优性归于实际建模的设备和短线路。长仿真默认检测重复状态，要求逐步仿真时用 `cycleSkip: false`，详见[压缩与验收](references/usage.md#压缩与验收)。
- 检查终端摘要和 `report.json`，交付前执行 `node "$BP" check 输出目录`。失败时根据缺料、放置、功率或堵塞信息重算。搜索耗尽可增加评估次数、变更起始编号。不得悄悄增加外供、换基地、放宽场地或调低产量。搜索未找到可行方案并不证明无解。

## 主动设计、改图和排障

需要修改已有图、定位瓶颈、固定设备或人工参与设计时，阅读 [编辑操作与指标](references/editor.md)。由你根据反馈选择下一步。使用同一会话连续运行 `node "$BP" edit 会话.json 操作.json`，输入可为单条 JSON、操作数组或标准输入。

1. 用 open 读取成果目录、独立原生图或 AKE。独立图需绑定用户的 spec 才能验证生产目标。要求从零参与设计时用 new，按 plan 分配设备、配方、仓储和暗管，再 add 和 connect。参考 [从零搭建蓝铁瓶](references/bottle-design.json)。不要把示例坐标照搬到不合适的产线。
2. 基准先 simulate。看 pass、实际入仓、各窗口和外供，按需用 devices、lines、dependencies、space、diagnose 查询局部。优先解决硬性问题。遇到停产沿空闲设备反查入口，遇到堵塞从出口查仓库、限流和副产物。满载线路只表示没有余量。
3. 用 lock 固定保留设备。可用 save 分支探索。压缩前看 blockers、空矩形、长线，preview 试移。使用 move、rotate、place、recipe、configure、disconnect 和 connect 实施修改。读取 pending 后用 reroute 补线。零流量先核对端口和准入，再决定修复筛选或换端口。
4. 可用 optimize 指定 ids 或 region，选择局部搜索、固定设备的 CP-SAT 或单独重布线。检查 attempts 和变化量。若通用求解没有改善，换一个有证据支持的局部方案，再 validate、simulate 和 compare。保持用户硬条件和已达标产量，禁止增加外供换面积。保留实测最优方案，记录未改善的原因。
5. 运行 export 和 check。不得交付带 pending 或未达标的草稿。导出目录保留锁，单独的原生图和 AKE 不含编辑会话锁。需要分享码时执行 share，参见 [分享码核对](references/sharing.md)。严禁将文件比对或已有参考码说成新图已在游戏内验证。

## 交付

优先提供 `blueprint.json`、可本地打开的 `layout.html` 和整套成果目录。仿真器地址为 <https://endfield.amiyabot.com/>，依次选择「蓝图模式 → 从文件导入 → blueprint.json」，保存后在对应基地放置。仅要求设计时无须往用户在线蓝图库保存数据。

报告实测产量、尺寸、额定用电、外部进料、存取线方位、图外接口、副产物去向及启动料。区分计划流量与预热后的实测流量。告知仿真假设外部电力和供料充足，检查了供电桩覆盖，未验证用户现有基地余量。已有固定设施或地形约束时，按用户提供的地图核对，不能把空地验收说成已在用户基地落位。

查看 `exchange`。只有 `simulated=true` 才可称交换文件在同等供料条件下通过回读仿真。`supplement.passed=true` 时写清另补物料。只通过几何回读时，交换文件仅供参考，说明缺失设置或产量差异，主交付用原生蓝图。两种 JSON 都不能当作 EF 开头的游戏分享码。若用户特别要求客户端直导，需有已验证的导入流程或工具，缺少时点明需要的接口说明或样例，仍完成可用文件。

