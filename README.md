# 抖音广告模板

当前版本：v1.0.25（2026-12-11）。本仓库包含可编辑Unity源工程、推荐流窗口交接实现、H5可复用模块与对应资源包，不只是二进制包。

## 另一台电脑模板不同：优先按需合并源码

本机Unity工程代码已修改，不只改资源包。另一台模板有自己的改动时，不以整包替换或整仓pull作为本次修复的默认操作。使用[六文件源码补丁与方法级接线说明](Tools/FeedViewport/Merge/按需合并说明.md)，独立提交`3111493`仅包含窗口修复，不夹带版本号、复访功能和资源包。

## 仅在需要整仓同步时更新

确认要同步整仓且已处理本地改动后，在该仓库目录执行：

```powershell
git pull --ff-only origin main
```

有本地修改或分支分叉时先处理自己的改动，不使用强制覆盖。源工程保持Unity 2022.3.62f1c1；Unity 6项目导入下方6000版资源包，不直接用Unity 6升级本源工程。

| 版本 | 资源包 | 实际导出编辑器 |
| --- | --- | --- |
| Unity 2022 | [2022版 v1.0.25](BuildPackages/v1.0.25_20261211/2022版DouyinAdEnergySystem_v1.0.25_20261211.unitypackage) | 2022.3.62f1c1 |
| Unity 6 | [6000版 v1.0.25](BuildPackages/v1.0.25_20261211/6000版DouyinAdEnergySystem_v1.0.25_20261211.unitypackage) | 6000.0.46f1 |

包直接来自各自编辑器，不是同一包改名；旧版保留。

若另一台电脑也通过全局Skill选包，Git拉取不会自动覆盖其用户目录。可使用该电脑已有的包库更新脚本显式同步：

```powershell
$tool = Join-Path $env:USERPROFILE ".codex/skills/unity-douyin-template-import/scripts/Manage-DouyinTemplate.ps1"
foreach ($family in @("2022", "6000")) {
    & $tool -Action Update -PackagePath "$PWD/BuildPackages/v1.0.25_20261211/${family}版DouyinAdEnergySystem_v1.0.25_20261211.unitypackage"
}
```

以上只更新选包库，不自动导入其他游戏；接入规范已随项目和包内文档提供，不依赖复制本机私人Skill目录。

## 源码中的修复

- `Assets/DouYinIconDemo/推荐流通用接入包/Assets/抖音/推荐流/Core/FeedViewportController.cs`：Unity有限尺寸复测，保持原有渲染比例；由引擎更新缓冲与输入。
- 同目录`FeedRecommendationManager.cs`：已接预览、FeedEnter、窗口变化、隐藏/退出及销毁生命周期。
- `Assets/Plugins/WebGL/FeedViewportBridge.jslib`：有效window优先、resize事件优先、无效值保留；不是固定screenHeight适配。
- `Assets/DouYinIconDemo/推荐流通用接入包/H5/FeedViewport`：独立H5测量和有限调度器，含测试；需要接目标引擎的同步apply，不复制整套来源游戏。
- 推荐流调试器明确宿主遮挡只是覆盖层，不限制玩法高度、不整体上移/缩小玩法、不将测试分辨率写入运行时。

详细边界见[窗口交接接入说明](Assets/DouYinIconDemo/推荐流通用接入包/推荐流窗口交接.md)。

## 跨电脑重生成与测试

安装Node.js 20或更新版本后，在仓库根目录运行：

```powershell
npm --prefix Tools/FeedViewport ci --ignore-scripts --no-audit --no-fund
npm --prefix Tools/FeedViewport run sync
npm --prefix Tools/FeedViewport test
```

默认源文件、生成模板和测试依赖都来自本仓库，不依赖原电脑用户名、磁盘路径、Codex Skill目录或另一款游戏的node_modules。

Unity后台构建入口为`BuildFeedViewportPackage.Run`：编译WebGL播放器脚本，再调用`ExportDouyinAdEnergyPackage`导出；`-douyinPackageOutput`指定输出目录，`-logFile`指定日志。新版本先修改导出器的版本号，不覆盖现有包。6000版需在独立兼容工程中使用对应编辑器实际导出。

## 验证范围

两版已分别通过WebGL播放器C#脚本编译、Editor导出、既有复访及预制体检查。窗口测量/调度器62项与JS桥41项测试通过。来源Canvas2D游戏的iOS问题由用户确认真机验收通过；Unity移植尚未做完整WebGL链接/SDK转换与真机验收，不能借用来源游戏结果。

默认最多6次检查，完成停止；不靠插屏恢复，不改广告时序、存档或玩法构图。每个实际接入游戏仍需验证不弹广告时铺满、比例正常及底部按钮准确命中。
