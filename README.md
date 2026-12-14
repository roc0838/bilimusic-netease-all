# roc0838.netease-all 插件

BiliMusic 插件：用已登录的网易云音乐账号，在宿主内浏览**音乐云盘 / 我的歌单 / 每日推荐**，并按整表顺序连续播放。

目标宿主：**BiliMusic 0.6.1 及以上**（`minAppVersion: "0.6.1"`）。0.6.0 只有 `netease.daily-songs`，云盘与歌单等四条路由是 0.6.1 才加入的。

## 构建

```sh
npm install
npm run build
```

产物：`dist/roc0838.netease-all-1.0.0.bmplugin`。构建流程为 `esbuild` 打包入口 → 固定时间戳 ZIP，同一份源码重复构建得到相同 SHA-256。

打包器会校验产物不含裸模块导入（宿主沙箱只允许相对模块），并去掉 esbuild 生成的源文件路径注释。

## 功能

| 分区 | 使用路由 | 说明 |
| --- | --- | --- |
| 音乐云盘 | `netease.cloud-songs` | `limit=200` 分批读取；以响应 `count` 为准推进，缺失时退化为 `hasMore` + 满页判断；跨页去重保序 |
| 我的歌单 | `netease.user-playlists` → `netease.playlist-detail` + `netease.song-detail` | 歌单列表按 `more` 分页；详情页 `n=200` 是静态参数，超过 200 首的歌单用 `trackIds` 顺序 + `song-detail` 分批补齐 |
| 每日推荐 | `netease.daily-songs` | 当日推荐 |

通用行为：

- 账号凭据由宿主代持，插件不接触 Cookie。
- 列表由宿主标准控件渲染，点击即按整表顺序连续播放。
- 未绑定的歌曲交给宿主 `match` 匹配 B 站音源；已绑定的复用原选择（`source` / `bilibili`）。
- 列表数据按「账号 + 分区」内存缓存 120 秒，翻页与关页续播不重复请求。
- 命令：`open-cloud`、`open-playlists`、`open-daily`。

## 宿主接口的两个易错点

1. **`accounts.request` 只接受一个参数。** 传入第二参数（如 `{signal}`）会直接报 `Invalid number of SDK arguments`，即使该参数是 `undefined`。
2. **响应字段投影会把数字和布尔转成字符串。** 宿主按 `fields` 白名单投影响应，标量统一成字符串，因此 `count` 是 `"1234"`、`hasMore` 是 `"true"`、`dt` 也是字符串；数组每层上限 2000 条。插件内统一用 `toInt` / `isTrue` 还原。

## 目录行与播放

`bilimusic.content.browse` 返回 `BrowseResult`，必填 `reread`。`playback` 只允许两种形态：

- `{kind: 'source', source: {provider: 'bilibili', videoId, partId?}}`：已绑定 B 站视频。
- `{kind: 'match', title, artists, album?, durationMs?}`：交给宿主匹配。协议不接受 `recordId` 等自定义来源标识字段。

## 文件结构

```
build.mjs                              # 打包脚本：esbuild + 确定性 ZIP
package.json                           # 构建依赖（esbuild）
plugins/desktop/roc0838.netease-all/
  manifest.json                        # 权限、命令、providers
  code/
    main.mjs                           # 账号、路由、分页、缓存、命令
    directory.mjs                      # content.browse 提供者 + 行构造
    data.mjs                           # 响应解析、数值还原、去重
    plugin-error.mjs                   # 本地 PluginError（相对导入，兼容宿主沙箱）
```

## 版本与摘要

- 插件版本：`1.0.0`
- `minAppVersion`：`0.6.1`，`hostApiVersion`：2
- 包大小：17,291 字节
- SHA256：`e5896d9b1b145ba0e76a98c923380dde7f7400d929c6c5e3f062a94586859ddc`

## 安装

1. 宿主升级到 0.6.1 或更高。
2. 从插件市场安装本插件（需先通过收录审核）。
3. 在插件工具中执行「音乐云盘 / 我的网易云歌单 / 网易云每日推荐」任一命令。
4. 首次会提示连接网易云音乐账号，连接后即可浏览。

本地回环调试（`bilimusic-plugin dev`）只适用于 macOS / Windows / Linux 的**调试构建**宿主，iOS 正式版无法使用该入口。

## 投稿

见同目录 `推送到作者仓库.md`。
