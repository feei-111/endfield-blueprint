# Endfield Blueprint · 终末地基建蓝图生成器

[v1.1.0 更新说明](docs/releases/v1.1.0.md) · [AI 蓝图编辑器](references/editor.md) · [English](README_EN.md) · [让 AI 安装](#让-ai-自动安装) · [手动安装](#手动安装) · [调用示例](#调用-skill) · [示例蓝图](examples) · [参数与验收](references/usage.md) · [算法与测试](docs/architecture.md) · [MIT](LICENSE)

> **非官方声明**
>
> Endfield Blueprint 是由玩家独立开发和维护的非官方工具，与《明日方舟：终末地》的开发商、发行商及运营方无隶属或合作关系。蓝图和仿真结果仅供参考，实际效果以游戏内表现为准。

给出产物、每分钟产量和场地限制，工具会计算配方、摆放设备、连接传送带和管道，再用 IndustrialPlanner 的仿真引擎测量实际产量。可以直接运行命令行，也可以让支持 [SKILL.md](SKILL.md) 和本地命令执行的 AI 助手完成规划。

> 在武陵生产息壤，每分钟 120 个，最多占 28×15 格。只外供清水和惰气，恰好使用一个双口暗管出口和一个单口暗管出口。

![武陵四核息壤实际施工图，四台天有洪炉共用气体散布机](assets/four-ovens.svg)

[这张图的输入规格](references/four-ovens.json) · [仿真器蓝图](examples/四核息壤/blueprint.json) · [验收报告](examples/四核息壤/report.json)

这套产线预热 450 秒后，在一小时仿真中产出 **7,200 个息壤**。两台采种机各用 50 个锦草启动。双口暗管两路各供清水 90/min，单口供惰气 6/min。仿真假设外部供料和电力充足。

## 安装 Skill

准备一个能读写本地文件、运行命令的 AI 客户端，例如 Codex 或 Claude Code。运行 `node --version` 确认 **Node.js 22 或更高版本**。基础规划和仿真无需安装其他依赖。只想用命令行可以[直接生成蓝图](#命令行生成第一张蓝图)。

### 让 AI 自动安装

把下面这段话发给 AI。将第一行的占位符换成浏览器地址栏中的仓库地址、已下载的 `endfield-blueprint.zip` 的本地路径，或已解压的项目目录。如果 AI 已经打开本项目，第一行直接写「安装来源为当前工作目录」即可。

```text
安装来源为 <仓库地址或本地路径>。
请把 endfield-blueprint 安装为当前 AI 客户端的用户级 Skill，供我在多个项目中使用。
如果是仓库地址，请下载仓库；如果是 ZIP，请先解压。找到含 SKILL.md 和 scripts/blueprint.mjs 的目录，
把整个技能目录安装为 endfield-blueprint，保留 scripts、references、agents 和许可文件。
检查 Node.js 版本是否至少为 22。用安装后的脚本在当前工作区的新目录生成每分钟 30 个紫晶零件的蓝图，
再执行 check 复测。告诉我安装路径、实际产量、施工图位置和下次调用方式。
```

### 手动安装

1. 从 GitHub Releases 下载技能包 `endfield-blueprint.zip` 并解压。只有源码时，选 **Code → Download ZIP**，解压后将含 `SKILL.md` 的目录改名为 `endfield-blueprint`。`endfield-blueprint-examples.zip` 只包含示例。
2. 选择下表中的一个位置，按需创建父目录，把整个 `endfield-blueprint` 文件夹放进去。用户级安装供所有项目使用，项目级安装只在目标项目中生效。

| 客户端 | 用户级父目录 | 项目根目录下的父目录 | 在对话中调用 |
|---|---|---|---|
| Codex | `~/.agents/skills/` | `.agents/skills/` | `$endfield-blueprint` |
| Claude Code | `~/.claude/skills/` | `.claude/skills/` | `/endfield-blueprint` |

例如，Codex 用户级安装后，入口应为 `~/.agents/skills/endfield-blueprint/SKILL.md`。Windows 文件资源管理器中可直接输入 `%USERPROFILE%\.agents\skills`。若使用 WSL 或远程工作区，请在运行 AI 和 Node.js 的环境内安装。

下载了技能包的用户也可以在 ZIP 所在目录执行以下命令。以 Codex 用户级安装为例，Claude Code 用户将 `.agents` 换成 `.claude`。

**macOS / Linux**

```sh
mkdir -p "$HOME/.agents/skills"
unzip endfield-blueprint.zip -d "$HOME/.agents/skills"
node "$HOME/.agents/skills/endfield-blueprint/scripts/blueprint.mjs" find 紫晶零件
```

**Windows PowerShell**

```powershell
$skills = Join-Path $HOME ".agents/skills"
Expand-Archive -LiteralPath .\endfield-blueprint.zip -DestinationPath $skills
node (Join-Path $skills "endfield-blueprint/scripts/blueprint.mjs") find 紫晶零件
```

### 调用 Skill

安装后在要保存蓝图的工作目录里新开对话。下面的提示词可直接发给 Codex。使用 Claude Code 时把开头的 `$endfield-blueprint` 换成 `/endfield-blueprint`。

**第一次使用**　先用一条简单产线确认 AI 能调用脚本并写出文件。

```text
$endfield-blueprint 在四号谷地生成每分钟 30 个紫晶零件的产线，保存到 output/parts。
请实际运行生成和复测命令，给我 blueprint.json、layout.html 和实测产量。
```

打开 `output/parts/layout.html` 查看施工图。在 `report.json` 中，紫晶零件的 `targets[].actual` 应达到 30。若 AI 没有识别到技能，请检查文件夹是否多套了一层，或直接让它读取安装目录里的 `SKILL.md`。

**指定硬性约束**　把产量、场地和输入限制一起写进需求。

```text
$endfield-blueprint 在武陵用 4 台天有洪炉生产息壤，每分钟 120 个，占地不超过 28×15。
只外供清水和惰气，双口和单口暗管出口各 1 个，暗管入口 0 个。
预热后仿真一小时，列出每个出口的流量、启动料和实际产量。
```

**继续压缩**　保留上次的整个成果目录，包括 `replay.json`。

```text
$endfield-blueprint 把 output/parts 里的产线再优化 4 轮，保留原来的约束和原图。
结果放到 output/parts-compact，复测后比较两版的占地、功耗和产量。
```

## 让 AI 直接改图

可以让 AI 读取已有原生图、AKE 文件或项目成果目录。编辑器保存设备锁和逻辑线路编号，每次修改后可查询局部、重接线路、查看端口流量、复测并比较多个方案。

```text
$endfield-blueprint 打开 output/parts，先实测产量，锁住仓库取货口。
检查空地和绕路，预览需要移动的设备，再重布线。保留原产量、功耗上限和原料边界。
比较改造前后的占地和入仓量，把通过验证的最小方案放到 output/improved。
```

以下操作从空图搭建蓝铁瓶产线，并对同一组设备继续优化。文件与目录名需尚未占用。

```sh
node scripts/blueprint.mjs edit design.json references/bottle-design.json
node scripts/blueprint.mjs edit design.json '{"op":"save","path":"before.json"}'
node scripts/blueprint.mjs edit design.json '{"op":"optimize","rounds":4}'
node scripts/blueprint.mjs edit design.json '{"op":"compare","sources":["before.json"]}'
node scripts/blueprint.mjs edit design.json '{"op":"export","dir":"output/improved"}'
node scripts/blueprint.mjs check output/improved
```

[编辑器操作表](references/editor.md) · [分享码与 AKE 核对](references/sharing.md) · [真实蓝图改造数据](benchmarks/editor.json)

实测蓝铁瓶从 90 格经局部搜索压到 78 格，再用可选 CP-SAT 压到 60 格。三版均为 25 kW，蓝铁矿 60/min，蓝铁瓶 30/min。缺少 OR-Tools 时仍可手动编辑、自动布线和局部搜索。

## 命令行生成第一张蓝图

准备 Node.js 22 或更高版本。在项目根目录或解压后的技能目录运行以下命令。基础功能可离线使用，无需安装 npm 包。

```sh
node scripts/blueprint.mjs make references/four-ovens.json output/four-ovens
node scripts/blueprint.mjs check output/four-ovens
```

1. 在浏览器中打开生成的 `output/four-ovens/layout.html`，查看设备朝向、物流图层、接线位置和启动料。
2. 打开 [IndustrialPlanner 网页仿真器](https://endfield.amiyabot.com/)，选择「蓝图模式 → 从文件导入」，选中生成的 `blueprint.json`。
3. 在 `report.json` 的 `targets` 中对照目标值 `perMinute` 和实测值 `actual`。重复生成时请使用新的输出目录。

**游戏导入范围**　主交付文件用于仿真器。另附的 `game.akeblueprint.json` 是 AKE 交换文件，可能丢失暗管供料、库存或端口设置。当前不能签发游戏内 EF 分享码，也未验证客户端直导。

## 自定义产线

```sh
node scripts/blueprint.mjs find 紫晶零件
node scripts/blueprint.mjs make 紫晶零件 30 output/parts
node scripts/blueprint.mjs refine output/parts output/parts-compact 4
node scripts/blueprint.mjs check output/parts-compact
```

多产物可以将下面的规格保存为 `plan.json`，然后运行 `node scripts/blueprint.mjs make plan.json output/dual`。

```json
{
  "base": "四号谷地",
  "targets": {"紫晶零件": 30, "蓝铁瓶": 15},
  "maxSize": [14, 12],
  "mode": "compact",
  "attempts": 4,
  "evaluations": 2500,
  "workers": 4
}
```

## 已验证示例

下载仓库后，可直接打开对应目录的 `layout.html`。下表中的交换图状态来自导出后回读仿真。需要补料的示例在 `report.json` 的 `exchange.supplement.patches` 中列出缺失设置。

| 产线 | 尺寸 | 实测产量 / 分钟 | 功耗 | AKE 回读 |
|---|---:|---:|---:|---|
| [四核息壤](examples/四核息壤) | 28×15 | 120 | 280 kW | 补料后达标 |
| [紫晶零件](examples/紫晶零件) | 3×14 | 30 | 30 kW | 直接达标 |
| [紫晶零件＋蓝铁瓶](examples/紫晶零件＋蓝铁瓶) | 14×6 | 30 ＋ 15 | 50 kW | 直接达标 |
| [赤铜零件](examples/赤铜零件) | 10×8 | 30 | 30 kW | 补料后达标 |
| [低容谷地电池](examples/低容谷地电池) | 9×13 | 6 | 60 kW | 直接达标 |
| [中容谷地电池](examples/中容谷地电池) | 15×14 | 6 | 90 kW | 直接达标 |
| [高容谷地电池](examples/高容谷地电池) | 45×37 | 6 | 505 kW | 补料后达标 |

## 可选求解器

- **CP-SAT** 可联合求解小规模设备、供电和短线路布局。使用已装好 pip 的 Python 运行 `python3 -m pip install --target .python -r requirements.txt`。
- **WebGPU** 用于批量摆位。若本地有兼容显卡和驱动，可运行 `npm ci --ignore-scripts --no-audit --no-fund` 安装 Node 绑定。用 `report.json` 中的 `search.gpu.evaluations` 核对实际参与次数。

缺少以上依赖时仍可用 CPU 搜索和仿真。不同的设备、时间预算及可选求解器会影响结果。搜索得到的紧凑布局没有全局最小面积保证。

## 测试与打包

在仓库根目录运行。未安装 OR-Tools 时会跳过依赖它的测试。

```sh
npm test
node tools/check-examples.mjs
python3 tools/package.py
```

最后一条命令在 `dist/` 生成可单独安装的技能包和示例包。参见[构建说明](docs/architecture.md)与[性能数据](benchmarks)。

## 许可与致谢

Copyright (c) 2026 [feei-111](https://github.com/feei-111)。项目代码使用 [MIT License](LICENSE)。

规划与仿真引擎基于 [hsyhhssyy/IndustrialPlanner](https://github.com/hsyhhssyy/IndustrialPlanner)，本项目的上游改动见[源码补丁](references/industrial-planner.patch)。第三方组件保留各自的[版权和许可声明](THIRD-PARTY.txt)。项目许可证不授予游戏商标或游戏素材的使用权。
