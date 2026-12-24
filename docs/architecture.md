# 从需求到验收

[项目首页](../README.md) · [输入参数](../references/usage.md) · [四核息壤规格](../references/four-ovens.json)

## 计算流程

1. [planning.mjs](../scripts/planning.mjs) 把物品名解析为注册表 ID，计算产量下限、上游配方和外供边界。用 `plan` 查看生产计划。
2. [search.mjs](../scripts/search.mjs) 先检查已有的同规格成果和可复用模块，再按预算搜索。CPU 线程领取布局任务，WebGPU 可参与批量摆位。候选按实际包围盒面积、实体数排序。
3. [lns.mjs](../scripts/lns.mjs) 从已有图还原设备间连接，局部重排并重连受影响的边。[cpsat.py](../scripts/cpsat.py) 为固定物流拓扑求解设备位置、旋转和短线路。求解器的最优状态只对该模型成立。
4. [verify.mjs](../scripts/verify.mjs) 在放置和供电检查后运行 Dense 仿真，分别验收原生文件、交换文件和补料后的交换文件。只有确认影响后续运行的状态重复时才快进，保留统计窗口和库存采样边界。可在规格中设置 `"cycleSkip": false` 逐步复测。
5. [blueprint.mjs](../scripts/blueprint.mjs) 导出蓝图、施工图、报告和回放文件。`check` 复测已有成果时需要整套同源文件。

## 性能数据

| 对照 | 数据文件 |
|---|---|
| 初版与第一次通用搜索优化 | [基线](../benchmarks/blueprint-benchmarks.json) |
| 并行复测、模块复用、WebGPU、增量评分 | [P0](../benchmarks/blueprint-p0-benchmarks.json) |
| 局部重排、CP-SAT、周期快进、线程调度 | [P1](../benchmarks/blueprint-p1-benchmarks.json) |

在 Intel Core Ultra 9 275HX、Node.js 26.15.0 的 P1 对照中，四核息壤从启动 CLI 到写盘的中位数由 1.833 秒降至 0.413 秒。这里使用了四炉模块，未命中历史整线索引，不含大模型生成规格的时间。紧凑模式多花时间搜索较小的布局。各次对照的预算、机器及计时口径见相应 JSON。

## 复测和构建

常规测试和打包均在仓库根目录执行。

```sh
npm test
node tools/check-examples.mjs
python3 tools/package.py
```

示例检查会对照存档的目标、输入、功率、暗管流量和交换图设置。技能包只包含运行、复测及重建引擎所用的文件。示例包包含七套蓝图，每套均有五个文件。两个包均保留 MIT 许可证和第三方声明。工作流仅执行检查并上传构建产物，不创建公开 Release。

## 重建内置引擎

日常使用不需要下载上游源码。修改仿真器或注册表时，准备 [IndustrialPlanner 对应版本](https://github.com/hsyhhssyy/IndustrialPlanner/tree/46b0491749740b232f9bc352a1990c6135a6c1b1) 的干净源码目录。下面假定两个项目为同级目录，并已安装该源码版本的构建依赖。在本项目根目录执行一次补丁应用和构建。

```sh
patch -d ../IndustrialPlanner -p1 < references/industrial-planner.patch
node scripts/build-engine.mjs ../IndustrialPlanner
npm test
node tools/check-examples.mjs
```

构建器会重新生成 `scripts/engine.mjs` 和 `THIRD-PARTY.txt`。若更换上游版本，检查补丁、注册表、回放兼容性及 [revision](../scripts/planning.mjs)。
