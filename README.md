# roc0838.netease-all 插件

BiliMusic 插件：用已登录的网易云音乐账号，在宿主内浏览**音乐云盘 / 我的歌单 / 每日推荐**，并按整表顺序连续播放。

目标宿主：**BiliMusic 0.6.1 及以上**（`minAppVersion: "0.6.1"`）。0.6.0 只有 `netease.daily-songs`，云盘与歌单等四条路由是 0.6.1 才加入的。

## 形态（与官方插件一致）

| 项 | 实现 |
| --- | --- |
| 入口 | `contributes.slots`：`explore.cards` 卡片「网易云音乐」，放在搜索页，与官方「每日推荐」「音乐榜」并列 |
| 页面 | `contributes.views`：`renderer: standard` + `registration: library` + `uiEntry: code/ui.js` |
| 列表 | 宿主 `TrackList` 绑定本插件目录键，按游标懒加载（首屏 1 次请求） |
| 播放 | 宿主负责：`catalog.search`（B 站匹配）+ `player.control`（起播整表队列） |
| 下钻 | 歌单行带 `directory: playlist:<id>`，按下后切到该歌单目录，页内提供「返回歌单」 |

`views.contribute` 用于发布搜索页卡片，`views.open` 的 `renderers` 只声明 `standard`。

## 构建

```sh
npm install
npm run build
```

产物：`dist/roc0838.netease-all-1.1.0.bmplugin`。构建为 `esbuild` 打包两个入口（逻辑入口 + 标准页 UI 入口）→ 固定时间戳 ZIP，同一份源码重复构建得到相同 SHA-256。

打包器会校验：产物不含裸模块导入（宿主沙箱只允许相对模块）、单行不超过 4000 字符（投稿 CI 的反混淆阈值）、图标文件存在。

## 功能与路由

| 分区 | 使用路由 | 说明 |
| --- | --- | --- |
| 音乐云盘 | `netease.cloud-songs` | 每页 100 首，按返回的原始条数推进游标；`count` 存在时以它判断是否到底 |
| 我的歌单 | `netease.user-playlists` | 每页 100 个，按 `more` 继续 |
| 歌单详情 | `netease.playlist-detail` + `netease.song-detail` | `trackIds` 决定全量顺序；内嵌 `tracks` 只有前 200 首，缺的按 100 首一批补查 |
| 每日推荐 | `netease.daily-songs` | 单次请求，短期缓存 180 秒 |

## 宿主接口的易错点

1. **`accounts.request` 只接受一个参数。** 传第二参数（如 `{signal}`）会直接报 `Invalid number of SDK arguments`。
2. **响应字段投影把数字和布尔转成字符串。** `count` 是 `"1234"`、`hasMore` 是 `"true"`、`dt` 也是字符串；数组每层上限 2000 条。插件内统一用 `toInt` / `isTrue` 还原。
3. **目录必须懒加载。** 宿主的 `ContentDirectory` 会在整表播放（`freeze`）时补齐所有页；首屏若整库预读，云盘 1000+ 首会连续发 7 次以上请求，容易超时并表现为「只有重试按钮」。
4. **`kinds` 里没有的播放形态会被拒。** `playback` 为 `match` 或 `source` 时，宿主会临时要求 `catalog.search`（`providers: bilibili`、`kinds: video`）；未声明授权时点行没有反应。起播另需 `player.control`（`actions: play`）。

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
    netease.mjs                        # 账号连接与按需分页读取
    directory.mjs                      # 目录行构造（歌曲 / 歌单）
    data.mjs                           # 响应解析、数值还原、去重
    plugin-error.mjs                   # 本地 PluginError（相对导入，兼容宿主沙箱）
```

## 版本与摘要

- 插件版本：`1.1.0`
- `minAppVersion`：`0.6.1`，`hostApiVersion`：2
- 包大小：137,338 字节（含标准页 UI 运行时，其中 @remote-dom polyfill 约 110 KB）
- SHA256：`e4e4f9af8c8c9e89e0926bba5ef310eb5dff6deeb593903b14091cb654e57c21`

## 安装与使用

1. 宿主升级到 0.6.1 或更高。
2. 从插件市场安装本插件（需先通过收录审核）。
3. 在搜索页点「网易云音乐」卡片，或用插件工具里的「网易云音乐」命令。
4. 首次进入若未连接账号，页面会给出「连接网易云音乐」按钮。

本地回环调试（`bilimusic-plugin dev`）只适用于 macOS / Windows / Linux 的**调试构建**宿主，iOS 正式版无法使用该入口。

## 投稿

见同目录 `推送到作者仓库.md`。
