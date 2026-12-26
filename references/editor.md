# AI 蓝图编辑器

默认 CLI 精简输出并合并批次回执。需要原始 results 数组时追加 --full。新增的自动修复、直供、模块、增量与筛选见[自动迭代和多基地](efficiency.md)。

在 Skill 根目录执行。Node.js 22+ 可运行编辑、布线、局部搜索和仿真。CP-SAT 需要按 [usage.md](usage.md) 安装 OR-Tools。所有路径相对执行命令的工作目录。会话是 JSON 草稿，保留原规格、设备、线路、锁、测点、待接线和最近一次测量。不要把会话交给游戏或仿真器。

## 一次完整操作

```sh
BP=scripts/blueprint.mjs
node "$BP" edit bottle.json references/bottle-design.json
node "$BP" edit bottle.json '{"op":"save","path":"initial.json"}'
node "$BP" edit bottle.json '[{"op":"space","fit":[3,3]},{"op":"dependencies","id":"shape"},{"op":"devices","id":"shape"}]'
node "$BP" edit bottle.json '{"op":"optimize","method":"lns","rounds":1}'
node "$BP" edit bottle.json '{"op":"optimize","method":"cp-sat","rounds":2}'
node "$BP" edit bottle.json '{"op":"compare","sources":["initial.json"],"detail":true}'
node "$BP" edit bottle.json '[{"op":"validate"},{"op":"export","dir":"final"}]'
node "$BP" check final
```

[这份操作数组](bottle-design.json) 从空图添加两个取货口、两台精炼炉、塑形机、入仓箱和供电桩，规划五条带并锁住取货口。先读完初次反馈，再决定是否沿用上述优化顺序。该输入在本次实测中从 6×15 经 6×13 到 6×10。可选求解器缺失或预算不足时，查看 attempts 中每次搜索的 reason，保留通过验证的方案。

## 调用协议

`node scripts/blueprint.mjs edit 会话.json 操作` 的最后一个参数可以是 JSON、文件名或读取标准输入的 `-`。支持单对象、操作数组、含 `revision` 与 `ops` 的对象。后者可在读取后拒绝过期修改。一个会话请按顺序调用。成功返回 `{ok:true,revision,results:[{op,value}]}`。修改结果包含新增、删除、变化、影响对象、线路和待接编号。失败时退出码为 1，JSON 包含从 0 起算的 index、op、相关 id 和 error。失败批次不提交会话。另存和导出只能放最后。合法的诊断命令可以返回 `ok=true` 同时 `pass=false`，表示测量完成但产线未通过。运行状态为空时先测量。

- 坐标从左上角零起算，向右为 x，向下为 y。坐标表示旋转后包围盒的左上角。朝向为绝对角度 0、90、180、270。区域 `[x,y,宽,高]`。独立原生文件裁去左、上空边，`originalOffset` 记录原坐标偏移。先导入再锁定。
- 端口键 `0.1` 表示第 0 个端口组的第 1 个端口。以设备查询返回的 key 和方向为准。线路 ID 代表两个物流节点之间的一条有向连接。转弯、直段和桥归入 cells，交叉共用桥格。分流、汇流、准入口及带配置的物流件也可以作为端点。未改的格件保留实体 ID，改线时用逻辑线路 ID 追踪，重新铺设的格件可能换 ID。
- 锁保存在会话和导出目录的 replay.json 中，覆盖设备的位置、方向、类型和配置。连接到设备的带和管仍可改接。单独传输 blueprint.json 或 AKE 时没有编辑器的锁。需要跨工具续搜时传会话或完整目录。

## 操作

下列各行均为独立请求。示例 ID 来自蓝铁瓶设计或历史紫晶零件图，应先查询当前 ID。

| 目的 | 输入 |
|---|---|
| 读取带回放的目录，沿用全部约束 | `{"op":"open","source":"result"}` |
| 读取外部原生 JSON、AKE 或原始游戏正文 | `{"op":"open","source":"factory.json","spec":{"targets":{"紫晶零件":30},"onlyInputs":["紫晶矿"]}}` |
| 从空图开始 | `{"op":"new","spec":{"targets":{"蓝铁瓶":30},"maxSize":[9,16]}}` |
| 外部文件未指定需求时，可先查询，再一次性绑定 | `{"op":"bind","spec":{"base":"武陵","targets":{"息壤":120},"external":["惰气"],"onlyInputs":["清水","惰气"]}}` |
| 需求与状态摘要，完整数据可加 full | `{"op":"read","full":false}` |
| 查表获取类型 ID，重名时用 ID | `{"op":"catalog","term":"精炼炉"}` |
| 区域查询，含线路格可加 all，按类型可加 type | `{"op":"devices","region":[0,0,6,5],"all":true}` |
| 设备配置、真实相邻格、端口规则与流量 | `{"op":"devices","ids":["shape","pole"],"detail":true}` |
| 直接或递归上下游 | `{"op":"dependencies","id":"shape","direct":false}` |
| 查看线路，可按 id、device、kind 或 region 过滤 | `{"op":"lines","device":"shape","kind":"belt","detail":true}` |
| 逐格占用与候选空地 | `{"op":"space","region":[0,0,6,15],"fit":[3,3],"grid":true}` |
| 试移，结果包含释放与新增的格坐标，不提交 | `{"op":"preview","pose":{"op":"move","id":"storage","x":1,"y":11}}` |
| 添加设备，取货器可加 item，加工设备可加 recipe | `{"op":"add","id":"aux","type":"power_diffuser_1","x":6,"y":0}` |
| 删除设备、相关线路和库存链接 | `{"op":"delete","id":"aux"}` |
| 锁定或解锁，均支持 id 或 ids | `{"op":"lock","ids":["ore-A","ore-B"]}` / `{"op":"unlock","id":"ore-A"}` |
| 移动、旋转、同时换位 | `{"op":"move","id":"storage","y":11}` / `{"op":"rotate","id":"shape","rotation":90}` / `{"op":"place","poses":[{"id":"pole","x":4,"y":6},{"id":"shape","x":1,"y":6}]}` |
| 裁去左、上空边，锁不允许移动时失败 | `{"op":"normalize"}` |
| 手动指定配方，多通道设备另加 channel | `{"op":"recipe","id":"shape","recipe":"r_shaper_iron_bottle_from_iron_nugget_basic"}` |
| 调整筛选、优先级、轮询或准入，null 清除覆盖 | `{"op":"configure","id":"a0","config":{"portGroups[0].ports[1].acceptRule":null,"portGroups[1].ports[0].priorityGroup":1}}` |
| 外供选料与仓库链接 | `{"op":"supply","id":"ore-A","item":"蓝铁矿"}` |
| 有限启动库存，group 和 slot 为索引，count 为 0 可清空 | `{"op":"startup","id":"seed0","group":0,"slot":0,"item":"锦草","count":50}` |
| 拆线，可加 pending 保留待接任务 | `{"op":"disconnect","id":"feed-A","pending":true}` |
| 新建传送带或管道，kind 可取 belt 或 pipe，in、out 可省略 | `{"op":"connect","id":"feed-A","from":"ore-A","to":"furnace-A","kind":"belt","out":"0.0","in":"0.1"}` |
| 重连，省略 ID 优先处理 pending，否则重布全部 | `{"op":"reroute","id":"wire-1","in":"0.0","size":[6,8]}` |
| 指定可移动设备、区域、搜索方法与轮数 | `{"op":"optimize","ids":["shape","storage","pole"],"region":[0,0,6,15],"method":"auto","rounds":4}` |
| 静态合法性 | `{"op":"validate"}` |
| 实测并缓存，可加 detail 读取全部统计 | `{"op":"simulate","warmup":180,"observe":300,"ticks":2}` |
| 诊断，按设备或线路 ID 过滤 | `{"op":"diagnose","id":"a0"}` |
| 同条件重跑当前方案和多个外部方案 | `{"op":"compare","sources":["initial.json","result",{"source":"raw.json","spec":{"targets":{"蓝铁瓶":30}}}],"detail":true}` |
| 另存可编辑分支 | `{"op":"save","path":"trial.json"}` |
| 完整仿真、回读、输出六件套，转换失败时无 AKE | `{"op":"export","dir":"result"}` |
| 逐项检查 AKE 或已有回读文件 | `{"op":"share","readback":"result/game.akeblueprint.json"}` |

## 根据数据迭代

1. 先用 `plan` 和 `find` 确认原料、配方、产量和设备限制。读取后先仿真。不要把计划配方提示当作实际运行配方。查看设备 measured.recipes 的 observed 和 cycles。
2. `space` 按实际格并集计数，管带重叠只算一次。groups 中 hole 指不接触边缘的连通空地。rectangles 给出能容纳 fit 的极大空矩形，可重叠。unusable 仅代表当前朝向下放不下该尺寸的格。blockers 给出四边的实体及线路。wideGaps 标记间隔超过一格的连接，detours 比较当前路径与端口间曼哈顿下界。障碍物或朝向可能使下界不可达。预览已包含拆线释放的格，最终效果要在重连后复测。
3. `simulate` 按观察期每个 tick 统计工作、空闲、等待输出和缺电状态，关闭周期跳过。端口流量使用观测期四个窗口，排除预热。设备效率汇总取加工及环境节点平均。理论产量按末级配方额定产能相加，循环或共享中间产物时应同时看实际入仓与净耗。logistics.perMinute 是各线末端流量之和，同一物品可能经过多条线。持续性看 targets.windows、库存样本、设备 inventory、blocked。短观测适合定位，导出按原始场景复测。
4. `diagnose` 的 port-conflict 给出筛选冲突，raw-shortage、input-wait 和 capacity-mismatch 分别提示原料不足、进料等待和上下游额定差异。先核对上游端口和实际供料。at-capacity、no-flow、branch-ratio 记录满载、零流量与分支比例，单独出现不能证明降产。结合设备 idle、blocked、环境范围、byproduct-backlog、check-startup 和实际目标差额决策。自动诊断为定位线索，以修改后的实测结果判定原因。
5. 移动后按 pending 重连。端口冲突可用 reroute 指定另一端口，或按实际需求改 configure。零格直连必须先移动或旋转相邻节点。对于导入图上的断带，先查询 orphanCells，清除残段再 connect。更换结构时直接增删节点和线路，随后验证。区域限制约束可移动设备，连接这些设备的路径可能经过区域外。要保留具体格件，可锁定其实体。
6. `optimize` 先跑基准。auto 针对无流量的冲突端口优先试其他口，再尝试 lns、cp-sat 和 route。可单独指定其中一种。局部搜索与 CP-SAT 使用当前设备和线路拓扑，锁直接进入求解，保留 ID 并复核完整锁记录。当前编辑器 CP-SAT 支持最多 32 个节点和 32 条非空短线路，每条最多尝试 2–5 格，仓库存取口固定。零长度直连、复杂外接场景或超出上限时，改用局部操作。输出 attempts 区分超时、不可用、建模限制与结果没有改善。
7. 先满足硬约束和端到端仿真，再按面积、线路总长、功率和堵塞率选优。成功基准不能降产或增加实测外供。故障图允许恢复原有进料预算。比较时固定 tick、预热、观测、电力假设和快进设置。各图保留各自的外供及启动库存，先核对 conditions 中的差异，不把供料不同的比较解释为纯布局收益。导出会拒绝残线、待接、超限、缺电、锁冲突、配方不符或未达标。交换文件状态和客户端验证另见 [分享码核对](sharing.md)。
