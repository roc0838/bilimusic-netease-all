# roc0838.netease-all

网易云音乐插件 for [BiliMusic](https://github.com/licpp/BiliMusic-Desktop)。
用已登录的网易云账号浏览音乐云盘、我的歌单和每日推荐，支持整列表连续播放。

## 目录

- `plugins/desktop/roc0838.netease-all/` — 插件源码（manifest + code）
- `build.mjs` — 确定性 .bmplugin 打包器
- `roc0838.netease-all-1.0.0.bmplugin` — 发布包

## 构建

`node build.mjs`

## 权限

仅使用宿主内置的网易云只读账号路由与封面图域名，播放走 B 站来源匹配。
