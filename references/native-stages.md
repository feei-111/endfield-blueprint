# 高密度求解器阶段表

JS 负责注册表、约束、回读和仿真，C++20 负责网格与搜索。现有 make、refine 继续使用原求解器。以下阶段独立验收。

| 阶段 | 工作与出口条件 | 状态 |
|---|---|---|
| 1 | 原生框架、JSON 接口、多层位图。用已知图对照实体、连接、占地和越界 | 已通过 |
| 2 | 全局几何布局、阵列、端口预留、锁定、存取线、环境和供电。用武陵 v1 验证全部节点能否合法放入 80×80 | 已通过 |
| 3 | 按端口布线、穿阵、桥接、拆线重布与回读。要求无断线、串线或额外供料 | 实现并通过 5 份样例。旧图 305/328。高容 12 炉版 346/346，14 炉对照 321/351，见全局清单 |
| 4 | 模拟退火、大邻域搜索、并行和断点。对照固定预算的首解耗时及成功率 | 已接入 joint，多进程并行，完整基准待测 |
| 5 | 仿真反馈和迭代，单城同时 7200 次维护、三站满兑、装备准入口测试及导出回读 | 12 炉版严格 80×80 通过，20 小时 7200/7200，三站逐时足额 |
| 6 | 集成生成流程、跨平台构建、回归和发布包 | CI 按 Windows、Linux、macOS 的 x64 和 ARM64 构建，全部通过后打通用包 |

高容版综合用例以仓库 tests/fixtures/武陵主城-1.7-开发/高容联合/12炉 下的 blueprint.json 和 constraints.json 为准。新版减设备验收见 [施工优化](trim.md)。原 v1 仅用作无发电回归。单图，外围不放生产或物流，所有中间品自给。重息壤与赫铜用平衡炉，辉铜走气体反应炉。维持交易重息壤 48、灼铜零件 6、优质芽针针剂 3、铜封明壤元件 30、铜封重装组件 30、辉铜能量块 60 每分钟。装备原件用准入口控制。几何通过后才进入布线，未通过联测的文件都不能交付为生产图。

## Release 安装与诊断

解压 `endfield-blueprint.zip` 并保留 bin 目录。运行 `node scripts/blueprint.mjs doctor --full`，若 native.available 为 true，直接使用原生命令。平台按 Node.js 进程判定，WSL 使用 Linux 版。Linux 和 macOS 推荐用 unzip 保留执行位。如果解压工具丢失了权限，对诊断列出的实际文件执行 `chmod +x "文件路径"`。源码包没有 bin 目录。

## 本地构建和测试

使用 CMake 3.18+、C++20、JsonCpp 开发库和 Node.js 22+。JsonCpp 只处理 JSON，计算层不依赖外部求解器。在 endfield-blueprint 目录执行以下命令。

```bash
cmake -S native -B native/build -DCMAKE_BUILD_TYPE=Release
cmake --build native/build --config Release -j 4
ctest --test-dir native/build -C Release --output-on-failure
node --test --test-isolation=none scripts/test.mjs scripts/*.test.mjs
```

完整回归需要源码仓库内的 tests/fixtures 和可选 OR-Tools。Release 技能包带运行时、原生源码及六种平台程序。运行时先查 bin/平台-架构/，再查 native/build/ 和其 Release 子目录。不影响原有 JS 求解器。需要静态链接 JsonCpp 时在配置命令后追加 `-DENDFIELD_PORTABLE=ON`，首次配置时下载固定版本依赖。

## 几何预检

```bash
node scripts/blueprint.mjs feasibility examples/四核息壤 ./四核几何 '{"attempts":12}'
node scripts/blueprint.mjs geometry-check ./四核几何
node scripts/blueprint.mjs feasibility city/武陵389/spec.json ./主城几何
node scripts/blueprint.mjs geometry-check ./主城几何
```

支持已有原生蓝图、成果目录或已接通的编辑会话。也可用以下规格引用来源，路径相对于规格文件。需要先有可提取的完整网络。只有生产目标时，先使用现有 JS 工作流建立生产图。

```json
{
  "source": "../v1.json",
  "constraints": "../constraints.json",
  "board": [80, 80],
  "lock": ["core"],
  "attempts": 48,
  "seconds": 30,
  "seed": 107,
  "islands": true,
  "islandArea": 500,
  "clearance": 12,
  "gasClear": true
}
```

- board 指严格矩形。原始负坐标保留并计入越界统计。外接仓储或管网的回放保持原尺寸和接口位置。lock 追加固定设备或线段，继承会话锁。
- constraints 为可选约束文件。支持 base 内部 ID、allWithin、maxSize、exactCounts、maxPower、required 配方数量、equipment 的 recipe 与 limit。targets 和 maxResources 传递给后续联测。几何阶段不计算供需或产量。
- attempts 为初始摆位尝试上限，seconds 是原生循环的软时间上限，seed 是搜索随机种子。未找到候选不代表无解。
- islands 尝试保留与气体环境设备紧密相连的短线模块，islandArea 限制并入后的包围盒大小，gasClear 保留这些模块内的原有管道通道。clearance 在长存取线端部尝试滑移取货口并预留通道。布局过紧可关闭 islands 或将 clearance 调为 0 后重试。
- 默认简报中的 geometryPass 仅表示放置、数量、锁、供电、静态气体覆盖、阵列、直连和原生回读通过。disconnected 是分层连通域测试未通过的待接线数，非零应重新摆放。零也不能证明能同时布通。线路容量与实际流量分开记录，没有实测数据时 measured 为空。
- geometry-check 需要原始来源和同目录的 network.json、solver.json、geometry.json、geometry-report.json，按原规格重新验收。详细字段可用 --full 查看。仅把 geometry.json 用作后续布线的输入。
- 求解采用启发式搜索。保持原来的阵列成员、通道配置和各分支穿阵顺序，按投射组一起平移、旋转。存取线保留源桩拓扑。当前不从零合成新阵型，也不证明最优性。

武陵案例的参数、输出和交接说明位于工作区的 `武陵主城-1.7-开发/原生布局/`。


## 通道宽度预检

新生成的几何结果在 C++ 选优前就检查通道。供电和设备落位通过的候选仍可能被拒绝。若所有候选都失败，只对评分最好的一份做空间修复并复查。原始摆位满足限制时也可作为候选，见 referencePlacement。未通过预检的几何数据仅供分析，正常布线不会在其上展开路径。已有几何目录可单独运行以下命令。

```bash
node scripts/blueprint.mjs width 几何目录
```

- 分别在带、管两层从四边扫描每个行列分界，按分界一侧的自由连通区统计能穿到另一侧的开放格边。每条格边同层只能通过一路。正交桥在两轴各有一条通道。允许走管的存取线只释放管道层。
- 每条线按起点、穿阵格序列和终点拆为必经段。某段只有一端在区内时，至少要穿越边界一次。折返的同一条线可贡献多次。端口和拓扑固定时 required 是宽度下界，available 是该区在当前摆位下的容量上界。前者更大可直接排除，反之还需实际布线。
- 结果见 capacity.json。axis=x、after=62 表示第 62 和 63 列之间，slots 是可通行的行号。axis=y 时含义对调。坐标从 0 起算。side=lower 指较小坐标一侧。edges 中重复 ID 表示同一条线必须多次穿越。overloaded 统计未通过的截面和连通区组合，不能当作未接线路数。widthPass 与几何合法性分开报告。

## 布线与回读

```bash
node scripts/blueprint.mjs route 几何目录 布线目录 '{"reuse":false,"seed":3,"rounds":100}'
node scripts/blueprint.mjs route-check 布线目录
```

C++ 在格点与进入方向上使用 A*，逐段连接锁定的阵列格。对折返路线可反向搜索。冲突格按历史使用情况涨价，拆下占用线路后重布，保留通过硬性检查且接通数量最多的路径集合，同数量优先短线。JS 生成仿真器实体，回读后逐边核对起止设备、端口、每格方向、阵列经过顺序、原设备配置、锁和仓库链接。禁止新增外供。宽度检验不能保证各线路转弯和桥接可以同时实现。

| 选项 | 默认与含义 |
|---|---|
| seed、rounds、ms | 1、100、30000。每个摆位的随机种子、布线轮数和软时间预算 |
| reuse | 默认 true。允许平移或旋转后仍然有效的原线。false 强制从空线路开始 |
| fallback | 默认 true。新摆位失败时允许复测同一原图的合法摆位。mode=source 表示使用了原摆位 |
| poses | 可选 JSON 文件，按设备 ID 指定完整的 x、y、rotation。保留设备和端口，重新验收锁、覆盖和放置。指定后只测这一份 |
| hints | 可选既有 paths.json，和 poses 一起用于继续修复。使用前重新验收，不兼容 reuse=false |
| partial | 默认 false。显式设为 true 才会对宽度不合格的摆位做诊断布线。失败始终返回非零退出码 |

所有输入路径相对于命令执行目录。保留原始来源和几何目录。route-report.json 记录候选、接通数和失败原因。路径写到 paths.json，逐线长度见 lines.json，未接线路和端口坐标见 pending.json。完整通过才写 blueprint.json。部分通过只写 partial.json，route-check 可核对已有连接，仍返回失败。预检即被拒绝时没有路径可以复核。productionVerified 固定为 false，产能联测属于第五阶段。

在源码仓库根目录执行 `node --test scripts/native-route.test.mjs` 可重跑原生布线回归。

## 阶段 4 · 联合重排

在项目根目录下使用以下命令。请为每次运行指定新目录，返回码 1 包含未布通的情况。若存在 joint.json 和 partial.json 可保留进度，先用 route-check 确认 rechecked，再将新目录作为下一轮输入。

```bash
BP=scripts/blueprint.mjs
D=tests/fixtures/武陵主城-1.7-开发/高容联合
node "$BP" joint "$D/joint-ports" 下一轮 '{"flexPorts":true,"seed":808,"iterations":500000,"cycles":4,"workers":4,"ms":5000,"flexBus":true}'
node "$BP" route-check 下一轮
```

- 每个 worker 启动独立的 C++ 进程。每周期每个进程以 iterations 与 ms 先到者为限。默认 1 进程、1 周期、100000 次尝试、8000 ms。周期之间共享候选。可复现对照应固定种子并给足时间让迭代先结束。
- C++ 以拥塞截面、未接线路和估算路径上的阻挡物选择重排区域。允许平移、旋转、成组推移、等面积交换、拆线再接与模拟退火。移动时保留未受影响的路径。当前固定投射炉和气体散布机，其余设备维持用户锁、原配方、端口及直连。搜索完成后按实际设备和路径重新导入检查。
- flexBus 允许基段单独改变朝向和位置，允许带存取口一起调整。基段到源桩可经其他有效段传递，部分边贴合有效，只有角点接触无效。存取口必须在端口反面接到有效基段或源桩。flexBus=false 保持这些设备当前的摆位。几何预检可选 preserveGroups，例如 `[["u1","u2"]]` 将两个节点合组作为初始布局提示。reserveArrays 可在几何阶段连同组内穿阵带一并留位，使用后若无法落位可关闭这个提示。
- flexPorts 默认关闭。开启后仅在同一组、同一优先级、同过滤规则和同种物流的端口内换口。固定锁与直连占用的端口不参与。多出口的自动选方、混合产物、概率产物及未知配方保留出口。可成组搬移短线路邻居。route-report.json 的 portChanges 随续搜保留，回读时再次核对。screened 为预筛淘汰数，geometryChecks 与 routeChecks 为周期内分别进入几何、路径检查的候选数，不含最终验收。
- joint.json 记录各轮种子、截面检查次数、移动、重布、淘汰和接通数。保留方案以导入回读通过为条件。成功只表示布线验收通过。不能用源图的产量替代已重排蓝图的实测。

## 阶段 5 · 高容武陵电池与采集用电

```bash
node "$BP" grid-check "$D/12炉/short.json" 短测
node "$BP" grid-check "$D/12炉/grid.json" 电力复测
python3 tools/ledger.py 电力复测
endfield-blueprint/native/build/endfield-geometry < 电力复测/energy.json
```

规格相对路径以规格目录为准。参见工作区高容联合/12炉/grid.json。source 指向完整原生图，constraints 绑定基地、场地、原料上限、设备和配方数量、目标与准入限额。rebuild 列出自动维护扣料的三种成品，其余目标计仓库净增。field 按矿机、水泵和气泵数量计入额定功耗，另根据实测取货量检查最低采集台数。水驱采矿按 1 矿另耗 1 水计算。未对野外地图选址和跨区管网做仿真。

启动可设置 startup.seconds、pause 和 items。只暂停列出的取货链接。默认仅结转指定的自产库存，设备和传送带重新起步。单基地推荐 startup.continuous=true，使用 Dense 原生运行态迁移接通取货链接，保留时钟、在途物流、配方进度、库存与燃烧中的电池。此时 items 仅用于报告先启结束时的库存，禁止再注入同一份库存。warmup 为恢复全厂后的预热秒数，observe 为正式观测秒数。emergencySeconds 默认 0，最大 1800，且不能延伸到正式观测。燃料用量根据引擎的配方完成事件计算。补跑一个燃烧周期仅用来确认窗口末尾尚在消耗的电池。电网从空蓄电起算，蓄电上限 100 MJ，不计基础发电。只有启动阶段指定时段的缺口可由应急供电承担。

电力核算目前限一座热能池。物流仿真按持续供电推进，C++ 按实际热能池燃料记录独立重放完整负荷。电量不够即失败，未模拟断电反馈。production.json 包含流量和逐次扣料，energy.json 是原生电力重放输入，report.json 记录每小时仓库、启动库存与联合结果。diagnostic=true 允许对越界工艺图进行独立诊断并保留违规记录，违规图整体不会通过。正式验收改为严格场地的 blueprint.json，关闭 diagnostic 后再跑。
