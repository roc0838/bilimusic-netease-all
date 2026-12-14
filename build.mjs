// 从源码构建确定性 .bmplugin：esbuild 打包逻辑入口与标准页入口 -> 固定时间戳 ZIP。
// 用法：npm install && npm run build
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))
const ID = 'roc0838.netease-all'
const pluginDir = path.join(root, 'plugins', 'desktop', ID)
const uiSource = path.join(root, 'src', 'ui.mjs')

const utf8 = 0x0800
const regularFile = 0x81a4
const minimumDate = 0x0021
const localSignature = 0x04034b50
const centralSignature = 0x02014b50
const endSignature = 0x06054b50
// 投稿 CI 的反混淆阈值：单行超过 4001 字符会告警。
const MAX_LINE = 4000

const crcTable = Uint32Array.from({length: 256}, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})
function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff]
  return (crc ^ 0xffffffff) >>> 0
}

let esbuild
try {
  esbuild = await import('esbuild')
} catch {
  console.error('缺少依赖 esbuild，请先在仓库根目录执行 npm install')
  process.exit(1)
}

const manifestBytes = fs.readFileSync(path.join(pluginDir, 'manifest.json'))
const manifest = JSON.parse(manifestBytes.toString('utf8'))
const view = (manifest.contributes?.views ?? []).find(item => item.renderer === 'standard')
if (!view || !view.uiEntry) {
  console.error('清单缺少标准页声明（renderer: standard + uiEntry）')
  process.exit(1)
}

// 入口打包为单文件：仅相对导入会被内联，产物不含裸模块导入（宿主沙箱只允许相对模块）。
async function bundle(entryPoint, label) {
  const built = await esbuild.build({
    entryPoints: [entryPoint],
    bundle: true,
    format: 'esm',
    charset: 'utf8',
    minify: false,
    legalComments: 'none',
    target: 'es2022',
    write: false,
    logLevel: 'silent'
  })
  // 去掉 esbuild 生成的源文件路径注释，避免包里出现本地路径。
  const code = built.outputFiles[0].text.replace(/^(?:\/\/[^\n]*\n)+/, '')
  if (/^\s*import .* from ['"][^.]/m.test(code)) {
    console.error(label + ' 产物仍含裸模块导入，会被宿主沙箱判为禁止能力')
    process.exit(1)
  }
  const longest = code.split('\n').reduce((max, line) => Math.max(max, line.length), 0)
  if (longest > MAX_LINE) {
    console.error(label + ' 产物存在超长行（' + longest + ' 字符），可能被投稿 CI 判为混淆')
    process.exit(1)
  }
  return code
}

const entryCode = await bundle(path.join(pluginDir, 'code', 'main.mjs'), '逻辑入口')
const uiCode = await bundle(uiSource, '标准页入口')

const files = new Map([
  ['manifest.json', manifestBytes],
  [manifest.entry, Buffer.from(entryCode, 'utf8')],
  [view.uiEntry, Buffer.from(uiCode, 'utf8')]
])
for (const icon of manifest.contributes?.icons ?? []) {
  const iconPath = path.join(pluginDir, icon.entry)
  if (!fs.existsSync(iconPath)) {
    console.error('图标文件缺失：' + icon.entry)
    process.exit(1)
  }
  files.set(icon.entry, fs.readFileSync(iconPath))
}

const fileData = []
const central = []
let offset = 0
for (const name of [...files.keys()].sort()) {
  const source = files.get(name)
  const filename = Buffer.from(name, 'utf8')
  const crc = crc32(source)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(localSignature, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(utf8, 6)
  local.writeUInt16LE(0, 8)
  local.writeUInt16LE(minimumDate, 12)
  local.writeUInt32LE(crc, 14)
  local.writeUInt32LE(source.length, 18)
  local.writeUInt32LE(source.length, 22)
  local.writeUInt16LE(filename.length, 26)
  const cd = Buffer.alloc(46)
  cd.writeUInt32LE(centralSignature, 0)
  cd.writeUInt16LE(0x0314, 4)
  cd.writeUInt16LE(20, 6)
  cd.writeUInt16LE(utf8, 8)
  cd.writeUInt16LE(0, 10)
  cd.writeUInt16LE(minimumDate, 14)
  cd.writeUInt32LE(crc, 16)
  cd.writeUInt32LE(source.length, 20)
  cd.writeUInt32LE(source.length, 24)
  cd.writeUInt16LE(filename.length, 28)
  cd.writeUInt32LE((regularFile << 16) >>> 0, 38)
  cd.writeUInt32LE(offset, 42)
  fileData.push(local, filename, source)
  central.push(cd, filename)
  offset += local.length + filename.length + source.length
}
const centralBytes = central.reduce((sum, b) => sum + b.length, 0)
const end = Buffer.alloc(22)
end.writeUInt32LE(endSignature, 0)
end.writeUInt16LE(files.size, 8)
end.writeUInt16LE(files.size, 10)
end.writeUInt32LE(centralBytes, 12)
end.writeUInt32LE(offset, 16)
const bytes = Buffer.concat([...fileData, ...central, end])

const distDir = path.join(root, 'dist')
fs.mkdirSync(distDir, {recursive: true})
const out = path.join(distDir, `${ID}-${manifest.version}.bmplugin`)
fs.writeFileSync(out, bytes)
console.log('BUILT:', path.relative(root, out), bytes.length, 'bytes')
console.log('files:', [...files.keys()].sort().join(', '))
console.log('SHA256:', createHash('sha256').update(bytes).digest('hex'))
