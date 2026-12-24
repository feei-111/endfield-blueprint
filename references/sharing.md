# 游戏分享码与文件核对

## 已实现的边界

- 原生 blueprint.json 保留设备 ID、格位、配置、线路格和仓库链接。仿真回放、编辑锁和原始要求保存在 replay.json。
- game.akeblueprint.json 使用 IndustrialPlanner 的 akeBlueprint 交换结构，格式标记为 `akeblueprint/1`。blue_print_data 包含名称、bp_size 和 nodes。设备用 template_id、变换、组件表示，传送带与管道可压缩成折线。上游 [导出器](https://github.com/hsyhhssyy/IndustrialPlanner/blob/46b0491749740b232f9bc352a1990c6135a6c1b1/src/shared/game-blueprint-export.ts) 的 share_code 是空字符串，转换不执行发布。导出器和 [导入器](https://github.com/hsyhhssyy/IndustrialPlanner/blob/46b0491749740b232f9bc352a1990c6135a6c1b1/src/shared/game-blueprint.ts) 代表本项目能验证的交换结构，尚未取得完整的官方客户端存储协议。
- [官方使用声明](https://endfield.hypergryph.com/news/0440) 确认游戏分享码由游戏中的分享流程提供。[官方研发通讯](https://endfield.hypergryph.com/news/7235) 的“创建蓝图与分享”说明了保存和按码获取。没有从该说明找到上传 JSON、离线编码或直接按码取得原始节点的规范。短码能引用复杂图纸，符合服务端索引的特征，具体存储、签发位置和生命周期尚未通过官方接口证实。

## 如何核对

```sh
node scripts/blueprint.mjs share result
node scripts/blueprint.mjs share result result/game.akeblueprint.json
node scripts/blueprint.mjs edit session.json '{"op":"share","catalog":"../IndustrialPlanner/public/blueprints","readback":"received.json"}'
```

`share` 只读取文件，验证结果写到标准输出。编辑器完整导出也生成 share.json。检查每台设备的类型、数量、相对格位、朝向和物理连线。不同格式的 ID 通过类型、坐标和角度重配。differences 列出逐设备的配方、端口过滤、优先级、库存等配置差异。slotLinks 和 linkDiff 另列仓库或暗管连接。分流器、汇流器、桥和准入口同样参与几何核对。只比较可被上游识别的内容，未识别的游戏组件不能因此证明无损。对比 supplied-file-only 仅说明文件一致程度，程序无法从文件确认其取得方式。

`report.json` 中 exchange.simulated 表示直接回读的产量验收。supplement.passed 表示在回放中补回指定的启动库存或供料才达标。两者均由 IndustrialPlanner 计算。即使几何与产量均一致，也要独立阅读配置差异。比如仓库链接可保留取货目标，但模拟器的无限库存标记会丢失。

`catalog` 可选，读取给定原生文件或目录下一级 JSON，只在图形、全部可读配置、连接、基地和仓库链接匹配时列出说明中已有的蓝图码，标注出处和未验证状态。描述文本可能过期。修改图纸后不得沿用旧码。工具不会拼接、猜测或替换 EF 码。没有游戏客户端实测时，issued 和 clientVerified 均为 false。

## 研究记录与下一步验收

核对了以下公开项目。

- [IndustrialPlanner](https://github.com/hsyhhssyy/IndustrialPlanner) 提供原生文件、游戏交换文件与仿真。
- [t2industry-parser](https://github.com/XiaHouSheng/t2industry-parser) 识别游戏截图并生成蓝图站数据，适合辅助检查可见几何。截图不能证明端口优先级、暗管配置或库存。
- [endfield-py](https://github.com/MR-LORD-REX/endfield-py/blob/main/src/endfield/models/factory/blueprint.py) 的公开模型持有已有的码、截图、地区及产出信息。[Talos Pioneers](https://github.com/Talos-Pioneers/api) 提供社区蓝图库。未找到将本地任意节点注册成游戏分享码的能力。
- [endfield-adb-factory](https://github.com/yang-34/endfield-adb-factory) 可通过 Android 界面操作已有游戏码和铺设设施，需要真实设备和已运行客户端。其文档中的导入起点是已有分享码。

本次核对了仿真器样例目录中 4 张说明含分享码的原生图。外部四核息壤原图匹配 1 条，新建的蓝铁瓶图匹配 0 条。没有把样例码当作生成结果。

要验收新图，仍需可用的官方写入流程，或在实际客户端照施工图搭建并保存为“我的蓝图”。在客户端完成分享后，从实际的分享结果复制码，再在目标客户端按码导入。记录服务器、客户端版本、导入结果和可核对的图纸数据。按设备、布线、筛选、优先级、暗管、仓库和启动库存逐项核查。若能取得导入后的原生或 AKE 正文，可通过 readback 复核，未在文件中保留的字段需在客户端单独确认。本次没有连通游戏客户端，未完成签发、按码回读或客户端验证。
