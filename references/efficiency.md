# 低开销调用与自动迭代

以下命令在 Skill 目录运行。换工作目录时将 BP 和示例文件改为绝对路径。Node.js 22+ 可离线使用，CP-SAT 需要可选的 OR-Tools。

## 已有图一条命令完成

```sh
BP=scripts/blueprint.mjs
node "$BP" edit bottle.json references/bottle-design.json
node "$BP" auto bottle.json bottle-out '{"rounds":3,"seconds":30}'
node "$BP" check bottle-out
```

输入可为会话、带 replay.json 的目录或已有原生图。独立文件无目标，需要额外的规格。下面是使用方法。

```sh
node "$BP" auto blueprint.json better '{"spec":{"targets":{"紫晶零件":30},"onlyInputs":["紫晶矿"]},"rounds":4}'
```

- 自动读取原图并仿真，按故障优先级尝试补缺口、重接待接线、恢复供电、换用开放端口，再轮换局部搜索、CP-SAT 和重布线。以已通过的方案为基准，先比较面积，再比较线路长度、功率和堵塞。原本达标的图没有更优候选时保留原图。未通过验收只写迭代报告，退出码 1。
- 用 lock 指定需固定的 ID 数组，ids 限定可移动设备，region 指定 [x,y,宽,高]。size 是额外的最终尺寸上限。原规格、锁定配置、产量和供料约束继续生效。原图有问题时以原需求的供料预算和已测产量为下限检查，禁止凭空加入未授权物料。
- rounds 默认为 6，范围 1–128。seconds 是搜索时间，不限制已开始的仿真和导出。可选 method 为 auto、lns、cp-sat 或 route。选区外设备和线路有变化的候选会被淘汰。
- 短测保持预热、供料和启动设置，观测 60 秒。原观测超过 90 秒时，通用搜索和重排会先淘汰仿真失败或目标至少 2/min 却完全无产出的候选。长周期或延迟启动可设置 screen=false。最终仍做完整时长仿真、原生回读和 AKE 检查。短测为启发式筛选，不保证全局最优。
- 完整尝试和初始问题见 iterations.json。验收指标、原料、启动料、交换差异见 report.json。命令行默认单行 JSON，批处理合并普通修改回执。追加 --full 获取原有完整字段和所有步骤。对象内 detail、full、grid、fields 显式请求的细节也会保留。编辑器的 ok 只说明操作是否提交，产线是否通过看 pass 或 passed。

## 只查变化、问题和相关设备

```sh
node "$BP" edit bottle.json '{"op":"devices","related":"shape","direction":"up","depth":1,"fields":["id","name","measured.work"],"limit":5}'
node "$BP" edit bottle.json '{"op":"lines","device":"shape","fields":["id","from","to","flow.perMinute"]}'
node "$BP" edit bottle.json '{"op":"issues","code":"port-conflict","fields":["device","port","position","line","action"]}'
node "$BP" edit bottle.json '{"op":"space","section":"rectangles","fit":[3,3],"limit":3}'
node "$BP" edit bottle.json '{"op":"compress","region":[0,0,9,16],"rounds":3}'
node "$BP" edit bottle.json '{"op":"changes","since":1}'
node "$BP" edit bottle.json '{"op":"changes","since":1,"section":"lines","limit":10}'
```

- devices、lines 可同时按 region、related、direction（up / down / both）、depth（1–32）、code 筛选。devices 可按 type、status 筛选，lines 可按 device、kind、pending 筛选。issues 支持 id、code、severity 和 region。space 的 section 可用 rectangles、detours、wideGaps、groups、gaps、unusable。字段可用点分路径，未找到时为 null。分页返回 total、items、offset，若有 next 则把它作为下一页 offset。显式分页默认每页 20 条，上限 500。
- diagnose 优先展示根因、坐标和建议操作，保留分类计数。按需查 issues 查看上下游字段和流量。缺仿真时查故障、运行状态或 measured、flow 字段会自动补测，需要绑定原始规格。症状和推断仍需用修复后的产量验证。
- changes 按提交批次记录最近 24 个版本的设备变化、线路、待接线、供料与产量差异。省略 since 时只读上一版本至当前的变化。过期会提示重新 read。加 limit 或 fields 时按设备分页，加 section=lines 时按变动的逻辑线分页。simulation=stale 表示改动后还没有实测。批次中的 changes 仅查询此前已提交记录。
- repair 优先修复故障，已达标会停止。auto 会继续压缩，compress 可指定区域。infer=false 禁止按唯一空闲供料源推断整条缺线。多个候选来源、过长的断口或无法绕开的锁定设施可能需要手工指定端点。place-near 使用 id、x、y、可选 radius，尝试最近的无碰撞位置并重连。也可在 auto 的 near 中指定。最终结果需通过验收。

## 直供改造与积累模块

```sh
node "$BP" edit one.json references/direct-design.json
node "$BP" edit one.json '{"op":"learn","name":"紫晶直供","description":"带自产纤维的紫晶零件线"}'
node "$BP" modules 紫晶
node "$BP" edit two.json '[{"op":"new","spec":{"targets":{"紫晶零件":60},"onlyInputs":["紫晶矿"],"options":{"warehousePortPlacement":"any"}}},{"op":"merge","name":"紫晶直供","prefix":"A-"},{"op":"merge","name":"紫晶直供","x":8,"prefix":"B-"},{"op":"simulate"},{"op":"export","dir":"double-out"}]'
```

- direct 可传 store、pickup 和可选 item，也可传 pairs 数组同时替换多对独立入仓口和取货口。先核对物料，再删除中转设备、连接上游与下游。要求每个中转端只有一条独立线路。共享箱、多带混料、明晦阵列的跨带转换需由 AI 明确重排或复用专项模块。auto 的 pairs 可完成改造和最终验收。
- learn 只收录经过完整验证的图，支持 region 或 ids 选择子集。选区只继承母图验证记录，拼装后要重测。默认存到当前工作目录 .endfield-parts，指定 library 可改变位置。重名会报错。modules [关键词] [目录] 列出匹配模块，--full 查看配方、设备数量、验证范围。内置同名模块优先。
- merge 支持 name 与 library，或用 source 读原生蓝图、会话、成果目录。可给 prefix 防止 ID 冲突，x、y 指旋转后的左上角，rotation 取 0/90/180/270。connect 为可选端点数组。模块不携带原会话的锁或外部测试设备。操作后须检验场地、锁和重新布线结果。
- make 和可复用的无锁编辑导出还会按规格自动写入 .endfield-modules 整线索引，已有图的引用与摘要匹配后才复验使用。规格 library=false 关闭该索引。learn 保存独立模块，不依赖母图路径。

## 多基地生成和联测

```sh
node "$BP" region make references/two-bases.json two-bases
node "$BP" region make rebuild rebuild-out
node "$BP" region query rebuild-out '{"section":"devices","id":"M-dark-craft","fields":["id","inputs","outputs"]}'
node "$BP" region query rebuild-out '{"section":"direct","item":"明状息壤"}'
node "$BP" region query rebuild-out '{"section":"timeline","ok":false,"limit":3}'
node "$BP" region check rebuild-out
```

- 两个示例分别从各基地生产规格生成、从 11 个已验证模块重组。rebuild 对应 references/rebuild.json。每个基地填写 base ID，再从 spec、source 原生 JSON 相对路径、modules 摆位表选一项。基地分工由调用方决定，程序负责各自生成、共享库存和联合验收。普通规划器的图外存取线会放进区域图，图外传送带、管道及定时补料不支持自动合图。
- resources 仅接受自然资源。引擎固定无限的清水或沉积酸需明确填 infinite，其他原料按每分钟整数上限输入。基地 caps 核对观测期平均用量，区域限速由共享仓库引擎执行，不能据此证明单个基地瞬时供给。禁止无限中间品。startup 可让第一基地先独立运行，保留指定自产中间品的实际收获。植物用有限的启动料。
- targets 为每分钟目标。sink=warehouse 检查净入仓，扣除其他线从仓库取走的部分。sink=rebuilding 检查入重建仓产量和逐周期实际扣料，两者都要通过。direct 逐物料要求全程无仓储中转且观测期消费达标。maxSize、maxPower、exactCounts 与引擎自带的地区设施上限均参与检查。
- 区域结果包含 region.json、report.json 和每座基地的原生图、施工图及交换文件。region query 从最近保存的报告取数，section 支持 bases、devices、issues、direct、timeline。修改文件后请重新用 region make 指向修改后的原生文件写入新目录。region check 回读核验，不覆盖原报告。重建示例每次完整测试耗时数分钟，已有通过的报告时优先用 query。区域 AKE 只核对几何，使用原生图复测。供电假定充足，未验证游戏客户端。
