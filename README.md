# roc0838.netease-all 插件

BiliMusic 插件：用已登录的网易云音乐账号，在宿主内浏览**云盘 / 歌单 / 推荐**，并按整表顺序连续播放。

目标宿主：**BiliMusic 0.6.1 及以上**（`minAppVersion: "0.6.1"`）。0.6.0 只有 `netease.daily-songs`，云盘与歌单等四条路由是 0.6.1 才加入的。

## 形态（与官方插件一致）

| 项 | 实现 |
| --- | --- |
| 入口 | `contributes.slots`：`explore.cards` 卡片「网易云音乐」，放在搜索页，与官方「每日推荐」「音乐榜」并列 |
| 页面 | `contributes.views`：`renderer: standard` + `registration: library` + `uiEntry: code/ui.js` |
| 列表 | 宿主 `TrackList` 绑定本插件目录键，按游标懒加载（首屏 1 次请求）；云盘为连续目录、歌单为固定顺序目录，点歌不再整表预读 |
| 播放 | 宿主负责：`catalog.search`（B 站匹配）+ `player.control`（起播整表队列） |
| 下钻 | 歌单行带 `directory: playlist:<id>`，按下后切到该歌单目录，页内提供「返回歌单」 |

`views.contribute` 用于发布搜索页卡片，`views.open` 的 `renderers` 只声明 `standard`。

## 构建

```sh
npm install
npm run build
```

产物：`dist/roc0838.netease-all-1.1.6.bmplugin`。构建为 `esbuild` 打包两个入口（逻辑入口 + 标准页 UI 入口）→ 固定时间戳 ZIP，同一份源码重复构建得到相同 SHA-256。

打包器会校验：产物不含裸模块导入（宿主沙箱只允许相对模块）、单行不超过 4000 字符（投稿 CI 的反混淆阈值）、图标文件存在。

## 功能与路由

| 分区 | 使用路由 | 说明 |
| --- | --- | --- |
| 音乐云盘 | `netease.cloud-songs` | 每页 100 首，按返回的原始条数推进游标；`count` 存在时以它判断是否到底。目录声明 `continuous: true`，队列取已加载页，播放到队尾再由宿主续读下一页 |
| 我的歌单 | `netease.user-playlists` | 每页 100 个，按 `more` 继续 |
| 歌单详情 | `netease.playlist-detail` + `netease.song-detail` | `trackIds` 生成位置 id（`p0`、`p1`…）与顺序摘要；`total` = 曲目数；首屏后宿主按 `entries` 每次 32 条读取，缺失曲目按 200 首窗口对齐补查一次 |
| 每日推荐 | `netease.daily-songs` | 单次请求，短期缓存 180 秒 |

## 宿主接口的易错点

1. **`accounts.request` 只接受一个参数。** 传第二参数（如 `{signal}`）会直接报 `Invalid number of SDK arguments`。
2. **响应字段投影把数字和布尔转成字符串。** `count` 是 `"1234"`、`hasMore` 是 `"true"`、`dt` 也是字符串；数组每层上限 2000 条。插件内统一用 `toInt` / `isTrue` 还原。
3. **目录必须懒加载，而且选歌时不能整表预读。** 宿主的 `ContentDirectory.freeze()` 会对「非连续、且没有顺序清单」的目录循环 `more()` 直到没有 `next`。云盘 1234 首（100 首/页）意味着点一下要再发 12 次请求才开始播放；歌单 600 首还要逐页补查曲目。两种目录各有对应形态：
   - **无界目录 / 无法预先得到 id 顺序**（云盘）→ `continuous: true`，省略 `total` 与 `order`。宿主直接用已加载页建队列，播到队尾时通过 `more` 追加。
   - **固定顺序且 id 顺序已知**（歌单 `trackIds`）→ `reread: true` + `total` + `order: {offset: 0, ids, digest}`。`freeze` 只按 `orderOffset` 拉 id 分块（每块 ≤200），条目不随顺序清单下发，由宿主按 `entries` 每次 32 条懒加载。`digest` = 完整 id 数组 `JSON.stringify` 的 SHA-256（小写十六进制），插件自行实现 SHA-256，不依赖运行时的 WebCrypto。
4. **同一目录版本里每个位置要有独立的 `sourceEntryId`。** 歌单里同一首歌出现两次时若两行用同一个歌曲 id，`ordered()` 的去重校验会直接判 stale。歌单用位置 id（`p0`、`p1`…），歌曲详情缺失（下架 / 灰歌）时降级成不可播放的占位行，而不是让整批 `entries` 失败。
5. **卡片副标题是单行不换行、没有省略号。** `explore.css` 对 `.explore-card-copy small` 只写了 `white-space: nowrap`，超出文案列宽（iPhone 约 8 个汉字，360dp 机型约 102px）会直接溢出卡片。卡片文案要短，`description` 取 `云盘 · 歌单 · 推荐`。
6. **`kinds` 里没有的播放形态会被拒。** `playback` 为 `match` 或 `source` 时，宿主会临时要求 `catalog.search`（`providers: bilibili`、`kinds: video`）；未声明授权时点行没有反应。起播另需 `player.control`（`actions: play`）。

## 目录行与播放

`bilimusic.content.browse` 返回 `BrowseResult`，必填 `reread`。`playback` 只允许两种形态：

- `{kind: 'source', source: {provider: 'bilibili', videoId, partId?}}`：已绑定 B 站视频。
- `{kind: 'match', title, artists, album?, durationMs?}`：交给宿主匹配。协议不接受 `recordId` 等自定义来源标识字段。

歌单行只带 `directory`，不带 `playback`；宿主据此渲染「进入」箭头。

## 文件结构

```
build.mjs                              # 打包脚本：esbuild（逻辑 + UI）+ 确定性 ZIP
src/ui.mjs                             # 标准页 UI 入口源码（defineView + element）
package.json                           # 构建依赖（esbuild、@bilimusic/plugin-ui 1.0.0）
plugins/desktop/roc0838.netease-all/
  manifest.json                        # 权限、命令、视图、插槽、providers、图标
  icons/entry.json                     # 插件矢量图标（卡片 / 页面共用）
  code/
    main.mjs                           # 命令、视图处理函数、插槽发布、providers 注册
    netease.mjs                        # 账号连接、按需分页、歌单顺序清单与 entries 懒加载
    directory.mjs                      # 目录行构造（歌曲 / 歌单）
    data.mjs                           # 响应解析、数值还原、去重
    sha256.mjs                         # 自包含 SHA-256（顺序清单 digest）
    log.mjs                            # 内存环形诊断日志、脱敏与一键导出报告
    plugin-error.mjs                   # 本地 PluginError（相对导入，兼容宿主沙箱）
```

## 版本与摘要

- 插件版本：`1.1.6`
- `minAppVersion`：`0.6.1`，`hostApiVersion`：2
- 包大小：157,698 字节（含标准页 UI 运行时，其中 @remote-dom polyfill 约 110 KB）
- SHA256：`f7420d06d4aa29fdac5b047cc35f4f8fcd2b2dfc2b8f41f6c4769e770eaa8e94`

## 诊断日志与一键导出（1.1.2 引入，1.1.3 沙箱兼容修订，1.1.4 入口上移，1.1.5 页面防锁死，1.1.6 手动复制降级）

标准页标题行末尾的「日志」按钮把内存日志写入剪贴板，用户直接粘贴即可反馈问题。

- 位置：Tab 栏下方标题行（`网易云音乐 · 云盘 · 用户名` + `日志` 按钮），进入页面第一屏可见，不再受云盘等长列表影响。
- 文案：三个栏目统一为「云盘 / 歌单 / 推荐」，标题格式为「网易云音乐 · 栏目 · 用户名」；歌单详情页保持歌单名与副标题，同样在标题行末尾带「日志」按钮。
- 布局：宿主横向 `Stack` 仅支持 `direction` / `gap` / `padding`、没有两端对齐属性，按钮紧跟标题文本之后；页面很窄时按钮会折到下一行靠左，不会溢出。

- 记录范围：`accounts.list` / `accounts.connect` / `accounts.request` / `browse` / 页面动作；完整保留**原始错误码与错误消息**，以及成功响应的顶层键名、数组长度、`count`/`hasMore`/`more` 与首条记录键名。
- 隐私：内存最多 150 条，不落盘、不上传；账号昵称与连接句柄做掩码，不含 cookie/token。
- 权限：`clipboard.write`（`types: ["text"]`），仅在点击按钮时调用；iOS 0.6.2 实测原生桥返回 `internal / 插件操作失败`，故 1.1.6 增加手动复制降级。`files.write` 不支持 iOS 故未采用。
- 复制失败后先用精简报告（≤3000 字符）再试一次 `clipboard.write`；仍失败则展示 `Input` 手动复制框（长按全选复制，不依赖宿主剪贴板 API）与末尾日志预览（可截图），提示含两次失败的错误码与原始错误字段。
- 1.1.5 修复：降级预览曾使用 `Text.lines: 12`，超出宿主契约上限（1..8），导致整次页面更新校验失败、页面被锁死在「页面更新失败」且无法切换 Tab。现在所有 Text 的 `value` / `lines` 均按契约夹紧并清洗非法字符，渲染异常也有兜底树，不再可能毒化页面。
- 0.6.6 宿主可用时通过 `console.info` 输出完整报告，配合 USB 实机调试 `bilimusic-plugin device logs --follow` 直接抓取；旧宿主无 console API 时安全跳过。
- 不调用 `diagnostics.log`：投稿沙箱不提供该能力的模拟数据，调用会产生未处理拒绝并使冒烟失败。

## 安装与使用

1. 宿主升级到 0.6.1 或更高。
2. 从插件市场安装本插件（需先通过收录审核）。
3. 在搜索页点「网易云音乐」卡片，或用插件工具里的「网易云音乐」命令。
4. 首次进入若未连接账号，页面会给出「连接网易云音乐」按钮。

本地回环调试（`bilimusic-plugin dev`）只适用于 macOS / Windows / Linux 的**调试构建**宿主。0.6.6 起支持通过 USB / 局域网连接正式版 iOS 客户端进行实机调试，见下节。

## 0.6.6 实机本地调试

```sh
npm install -g @bilimusic/plugin-tools@1.11.0
node sync-cli-debug.mjs                         # 同步源码到官方 CLI 项目结构 cli-debug/
bilimusic-plugin dev ./cli-debug --device --usb ios
```

设备端：设置 → 应用更新 → 连点「当前版本」7 次 → 设置 → 插件设置 → 开发 → 开启「电脑调试」，粘贴终端显示的 `usb:` 配对码；只用已导入插件排查时可改用 `bilimusic-plugin device pair --usb ios`。Windows 需安装 libimobiledevice（`idevice_id`、`iproxy` 在 PATH 中），iPhone 选择「信任此电脑」。连上后用 `bilimusic-plugin device logs --follow` 查看日志与 `console.info` 输出。

## 投稿

见同目录 `推送到作者仓库.md`。
