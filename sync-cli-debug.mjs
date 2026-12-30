// 把本插件源码同步成 @bilimusic/plugin-tools 1.11.0 可直接 dev / build 的项目结构。
// 官方 CLI 要求 manifest.json 在项目根目录、入口源码位于 code/ 与 icons/，
// 并把 code/ui.mjs（对应 src/ui.mjs）编译为清单声明的 code/ui.js。
// 用法：node sync-cli-debug.mjs
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.dirname(decodeURIComponent(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'))
const ID = 'roc0838.netease-all'
const SRC = path.join(ROOT, 'plugins/desktop', ID)
const OUT = path.join(ROOT, 'cli-debug')
const CODE = ['main.mjs', 'netease.mjs', 'directory.mjs', 'data.mjs', 'sha256.mjs', 'log.mjs', 'plugin-error.mjs']

fs.mkdirSync(path.join(OUT, 'code'), {recursive: true})
fs.mkdirSync(path.join(OUT, 'icons'), {recursive: true})
fs.copyFileSync(path.join(SRC, 'manifest.json'), path.join(OUT, 'manifest.json'))
for (const name of CODE) fs.copyFileSync(path.join(SRC, 'code', name), path.join(OUT, 'code', name))
fs.copyFileSync(path.join(ROOT, 'src/ui.mjs'), path.join(OUT, 'code/ui.mjs'))
fs.copyFileSync(path.join(SRC, 'icons/entry.json'), path.join(OUT, 'icons/entry.json'))
console.log('synced to', OUT)
