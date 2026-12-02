# Atrium · v1.23.2 更新说明

> 发布日期：2026-12-01
> 上一个版本：v1.23.1
> 交付形态：**仅 Electron 便携版**

---

## 一、核心修复与性能优化

1. **灯箱切图卡顿、闪烁与解码调度重构**
   - [lightbox.js](file:///c:/Users/qwert/Documents/AI/Atrium/js/lightbox.js)：移除 `_preloadNeighbors()` 为当前大图重复建代及并发 `+2` 预取；限制 `screenInflight` 仅对 `<= 4MP` 复用并置于 `cancelPrefetch(false)` 之前，避免大图等待 `convertToBlob`；修复 `_needPx(meta)` 复用当前图旋转角问题、同 URL 点击空白转圈、`pointercancel` 状态卡死、`_upgradeToFull` 缩放回跳及失败恢复、删图后胶片条点击索引错位与对比图尺寸回退问题，并将胶片条构建切换至 `DocumentFragment`、`scrollIntoView` 延后至 `requestAnimationFrame`。
   - [thumb.js](file:///c:/Users/qwert/Documents/AI/Atrium/js/thumb.js)：`screenMake` 放行 `prio >= 1` 的过期预取中止；恢复 `desired` 可视区同级优先排序；在灯箱打开期间将 `prio >= 2` 并发限流至 2 槽，为前台/邻图预留解码槽；修复 `bigURL(meta, preferScreen)` 优先序、`warmImgs` 等 `im.decode()` 真正就绪后再置位、`loadImageEl` 拖拽 RAW 泄露及 `releaseBig` 绕过 `pinURL` 问题；不透明 PNG/WebP 屏幕代理通过 `Util.hasNoAlpha()` 切至高速 JPEG 编码（`0.85`），含透明图保留降质后的 `image/webp`（`0.78`）。
   - [index.html](file:///c:/Users/qwert/Documents/AI/Atrium/index.html) & [css/lightbox.css](file:///c:/Users/qwert/Documents/AI/Atrium/css/lightbox.css)：为 `#lbImg` / `#lbCmpImg` 添加 `decoding="async"`；移除 `.lb-img` 常驻 `will-change: transform`，仅在交互/动画态启用 GPU 合成层。

2. **主进程安全、回收站 I/O 并发与传输链路优化**
   - [main.js](file:///c:/Users/qwert/Documents/AI/Atrium/deploy/electron/main.js)：`vf:exportFiles` 补齐 `exportAllowed(dir)` 与 `picAllowed(it.src)` `realpath` 校验；`writeTrashLog` / `writeLast` 引入串行队列锁与唯一临时文件，批量删除/还原合并单次写盘；`findTrashed` / `parseTrashInfo` 全异步化并加入 2 秒 `$Recycle.Bin` 扫描缓存；`vf://pic/` 改用 `Readable.toWeb(fsx.createReadStream(abs))` 直接流式响应并补充 20 项 / 48MB 的 RAW 预览 LRU 缓存；顶层扩展 `UV_THREADPOOL_SIZE = '16'`，并为 `picAllowed` 增加 2 秒短周期 `realpath` 缓存；`vf:trashLog` 返回上限提升至 `TRASH_MAX`（200）、`vf:trashPreview` 支持 RAW 预览、相框退出判断 `quitting`、底色/标题栏对齐 `#f5f5f7` / `#55555b`。
   - [preload.js](file:///c:/Users/qwert/Documents/AI/Atrium/deploy/electron/preload.js)：`onFrameClosed` / `onFrameMoved` / `onCommand` 返回取消订阅函数。

3. **网格、设置、相框与元数据解析细节修复**
   - [css/main.css](file:///c:/Users/qwert/Documents/AI/Atrium/css/main.css) & [grid.js](file:///c:/Users/qwert/Documents/AI/Atrium/js/grid.js)：补齐 `180°` / `270°` 瓦片旋转样式并修正隐私模糊覆盖旋转的问题；瓦片节点加入 `el._gen` 防止快速滚动异步回写串图；非裁切缩略图尺寸改用 `Math.max(p.w, p.h)`，并改由 `Thumbs.thumbPeek` 跨档位判定触发 `_upgradeThumbs()`，消除重排跨档后二次打开缓存未命中；修复快速滚切下的收藏同步。
   - [app.js](file:///c:/Users/qwert/Documents/AI/Atrium/js/app.js)、[settings.js](file:///c:/Users/qwert/Documents/AI/Atrium/js/settings.js) & [state.js](file:///c:/Users/qwert/Documents/AI/Atrium/js/state.js)：启动补齐 `infoAuto` / `stripAuto` / `slideshowMs` 与 `sortKey` 同步；`Settings._sig()` 纳入 `showFrame` 状态防止开关面板显隐态不同步；修复 `theme:auto` 监听器泄漏；「恢复默认」补齐 `sidebarOpen` / `sortKey` / `sortDir` / `pageSize`；烘焙旋转释放临时 Blob URL；`undoDelete` 同步刷新回收站视图；`clearRotations()` 递增 `rev++`。
   - [frame.js](file:///c:/Users/qwert/Documents/AI/Atrium/js/frame.js) & [css/frame.css](file:///c:/Users/qwert/Documents/AI/Atrium/css/frame.css)：修复同 URL 切图 20 秒假超时、90°/270° 旋转裁切与 `this.ms` 播报节流属性名错误。
   - [exif.js](file:///c:/Users/qwert/Documents/AI/Atrium/js/exif.js)、[loader.js](file:///c:/Users/qwert/Documents/AI/Atrium/js/loader.js) & [util.js](file:///c:/Users/qwert/Documents/AI/Atrium/js/util.js)：修复 `0xDA` / `0xFF` 与 Sub-IFD `0xa002`/`0xa003` EXIF 解析；单张删除补传 `meta` 快照与 `pagehide` 刷盘 `dimDirty`；`looksAnimated` 改为按 PNG/WebP chunk 结构扫描并新增 `Util.hasNoAlpha()`。

---

## 二、验证状态

- **单元测试（`npm run test:unit`）**：全部 22 个测试套件通过。
- **回归套件（`node deploy/electron-test/run_all.js`）**：55 / 56 个套件、632 / 633 项断言通过（含 `perf` 15/15、`lbscreen` 22/22、`settings` 75/75、`selftest` 35/35、`rotfinal` 1/1；仅无 Explorer `Shell_TrayWnd` 的受限运行会话下 `desktopui` 缩略图按钮 `setThumbarButtons` 返回 `false`）。
- **构建与交付校验**：`assemble.js`、`pack.js`、`verify_zip.js` 与 `7z.exe t` 全部通过。
