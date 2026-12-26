---
name: endfield-blueprint
description: 为《明日方舟：终末地》四号谷地、武陵的集成工业设计产线。按物品、每分钟产量、外供与占地要求生成 IndustrialPlanner 原生蓝图、AKE 交换文件和施工图，运行物流仿真、复测已有成果。支持自动修复、直供改造、增量查询、模块复用、区域多基地联测和重建禁区生产。适用于终末地基建蓝图的生成、改造、排障和验收。
---

# 终末地基建蓝图

把需求转换为可运行的蓝图文件。用自带的 Node.js 22+ 脚本执行规划、布线和验证。通用搜索、局部重排和仿真可离线运行，无需安装依赖。可选 WebGPU 用于批量摆位，Python OR-Tools 用于 CP-SAT 约束求解。以下 `$BP` 指本文件同目录下的 `scripts/blueprint.mjs` 绝对路径，成果写到用户工作目录。

安装或排查依赖时使用 `node "$BP" doctor`。Release 自带 Windows、Linux、macOS 各自 x64 和 ARM64 的原生程序，安装时保留 bin 目录。按任务查看 native、cpSat、gpu 各自的 available 和失败原因。原生不可用时按[构建说明](references/native-stages.md)排查。缺少可选依赖时继续可执行的 JS 工作，不能声称已完成原生验收。

## 优先减少工具往返

使用默认的单行 JSON 简报。只在需要指定字段时用 fields、limit 或 region，兼容旧脚本可追加 --full。不要把整个蓝图、会话、仿真日志或报告读入对话。完整命令、示例和限制见[自动迭代和多基地](references/efficiency.md)，按需求读对应小节。

- 已有成果或会话优先执行 `node "$BP" auto 来源 新目录 '{"rounds":6}'`，锁定关键设备用 lock 数组。独立蓝图用 spec 传原始约束。程序负责诊断、尝试修复、短测筛选、完整仿真与导出。pass 为真且 improved 为假表示保留原图。失败查 issues 和 iterations.json 中的原因。
- 会话连续改造优先用 auto、repair、compress、direct、place-near、merge。简报中 ok 表示批次提交成功，另看 pass 或 passed。用 changes 和 since 获取增量。先查 modules，再决定是否新建同类布局。成功方案可用 learn 收录。锁定、产量、外供和场地约束始终有效。
- 重建禁区持续维护优先核对 references/rebuild.json 的需求和资源，匹配时用 `node "$BP" region make rebuild 新目录`。其他多基地用 region make 规格.json 新目录。结果优先 region query 查指定机器、直供量或漏交周期，复验用 region check。不要用单基地 check 验收共享仓库图。
- 长测不需要反复读日志。程序执行期间做其他工作或等待完成，再读一次简报。只在自动修复失败或需要改变结构时由 AI 进一步干预。

## 设备预算与施工成本

- 目标包含设备上限、已有设施或手工施工时，读[设备名额与施工难度](references/trim.md)。新图用 maxDevices 限图内名额，reservedDevices 预留图外设施，objective 可选 devices 或 build。已有图用 `node "$BP" trim 来源 新目录 选项.json`。电网联测输入用 grid.json。锁定已建成的设施，必要时关闭 swapDocks。
- 只比较满足硬约束的结果。检查报告中的 devices、over、beltBridges、longestRun、selfCrossings、bends、detour、effort 和实测产量。图外名额按实际数据填写，缺失时报告假设。field 为用电清单。已有暗管供料优先使用已知峰值 rates，历史流量仅作估算。跨模块储存箱合并需显式 storage=true。只保留通过生产复验的输出。

## 高密度几何预检与自动布线

已有完整原生蓝图，需要核对阵列、极限场地或重排布线时，先读[原生求解阶段表](references/native-stages.md)。原生求解器是可选组件，原有 JS 流程继续可用。

1. 用 `node "$BP" feasibility 几何规格.json 几何目录` 预检。设备摆位通过后还要看 pass、widthPass 和 disconnected。对旧成果先用 `node "$BP" width 几何目录`。切面缺宽时读 capacity.json 的第一条超载记录，根据轴、坐标、必经次数、剩余槽位和线路 ID 调整设备。不要给已证明过窄的固定摆位追加排线轮数。
2. 运行 `node "$BP" route 几何目录 新输出目录`，用 `node "$BP" route-check 新输出目录` 从文件复核。默认允许回到满足原约束的原始摆位。检查 mode，禁止将 source 说成新摆位。指定 poses 可验证已调整的摆位。只在诊断和对照时显式用 partial。
3. 布线通过要求 pass、missing 为零以及复核成功。只有 partial.json、geometry.json 或 pending.json 时保留为草稿。第三阶段未验证实际生产。生产交付前必须再运行适合该蓝图的仿真与原需求验收，禁止沿用旧图的产量。

## 高密度局部重排与供电

- 高密度任务先按生产模块保留已接通区域。候选阶段只核对变更区的端点、交叉和覆盖。所有模块合并后按新拓扑检查完整线路集合，记录与旧拓扑的差异。未全通时不要反复跑整城长测。
- 用 joint 的 `flexPorts:true` 尝试等价端口、短线相连的设备成组移动与取货口换位。先按缺线数与预计代价淘汰劣解。锁、直连和端口过滤仍有效。多产物的出口要按下游用途过滤，特别是清浊分流。几何连通后再看设备实测流量。
- 单主城阵列可设置 `startup.continuous:true`，先关闭 pause 中的取货口，给阵列供气，再接通这些取货口。保持同一条运行时间线。先观察 300～600 秒，按 production.json 里的 pulls 与 deposits 查库存透支，检查长种植回路启动料。短测通过后才做用户要求的长测。三站按逐时仓库净增核算，启动库存不得计入交易收入。

- 用户允许错位或拐弯时，把源桩和各基段视作可独立调整的设备。用 `node "$BP" joint 布线目录 新目录 '{"workers":4,"cycles":3,"iterations":300000,"ms":5000}'` 继续联合搜索。它接受通过 route-check 回读的部分布线草稿。每个周期分享最佳合法摆位，优先修复未接线路和超载截面，选中方案再跑 route-check。flexBus 默认为 true，false 时冻结存取线和存取口。禁止无视用户的锁或把错位当成强制要求。
- 要求自供电时，单座热能池的武陵联合生产图用 `node "$BP" grid-check 规格.json 新目录`。按实际燃料完成时刻、全城额定负荷和野外设备核算。应急供电默认关闭，只有用户确认可用时才按启动时限设置。先验收场地和布线，再验收供电、生产、仓库以及逐时交易。诊断图可查原因，整体 pass 为 false 时不能交付。选项与口径见[原生求解阶段表](references/native-stages.md)。
- 报告要区分仅检查供电桩覆盖、引擎真实电力运行、按物流实测燃料轨迹独立核算电网三种情况。最后一种采用供电充足时的物流轨迹逐段检查电量。若断电，须判失败，不能声称断电后还能保持产量。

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

报告实测产量、尺寸、额定用电、外部进料、存取线方位、图外接口、副产物去向及启动料。区分计划流量与预热后的实测流量。说明实际供电和外供条件。未做电力联测时，注明仅查供电桩覆盖，假设外部电力充足。已有固定设施或地形约束时，按用户提供的地图核对，不能把空地验收说成已在用户基地落位。

查看 `exchange`。只有 `simulated=true` 才可称交换文件在同等供料条件下通过回读仿真。`supplement.passed=true` 时写清另补物料。只通过几何回读时，交换文件仅供参考，说明缺失设置或产量差异，主交付用原生蓝图。两种 JSON 都不能当作 EF 开头的游戏分享码。若用户特别要求客户端直导，需有已验证的导入流程或工具，缺少时点明需要的接口说明或样例，仍完成可用文件。

