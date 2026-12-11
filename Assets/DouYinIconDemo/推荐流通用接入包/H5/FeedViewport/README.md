# 推荐流窗口测量与有界检查

来源：无名高手feed-window-20261211-1，2026-12-11用户确认iOS真机通过。本目录是抽取后的可复用代码，不是所有游戏免接线补丁。

- feed-viewport.js：createFeedViewport({getSystemInfo})，read(event?)查询并返回最新快照；snapshot()不发查询。
- feed-viewport-controller.js：createFeedViewportController(options)，从既有预览/FeedEnter/show/resize调用begin(reason,event)，隐藏调用hide，结束调用dispose；不要重复监听宿主事件。
- options.apply(snapshot, {reason, forceLayout})必须同步连接原引擎的布局、缓冲、绘制、命中区域和输入映射；仅buffer变化时写宽高，并同次重绘。保留原画质/DPR，不改世界坐标或玩法布局。调度器不会擅自修改canvas。
- 调度依赖显式注入requestAnimationFrame、cancelAnimationFrame、setTimeout、clearTimeout；默认最多6次，完成停止。可配置有界checkDelays，使用方式以函数注释为准。
- 快照width/height/dpr未取得时为null，不得拿null生成零尺寸画布。系统失败/零值保留最后有效值。
- 运行测试：node --test tests/*.test.cjs。测试不等于其他游戏或Unity真机验收。

Unity 2022/6000包内已有FeedViewportController与FeedViewportBridge.jslib；非Unity项目不要导入unitypackage。
