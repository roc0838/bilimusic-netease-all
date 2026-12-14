// 从源码构建确定性 .bmplugin：esbuild 打包 -> 固定时间戳 ZIP。
// 用法：npm install && npm run build
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))
const ID = 'roc0838.netease-all'
const pluginDir = path.join(root, 'plugins', 'desktop', ID)

const utf8 = 0x0800
const regularFile = 0x81a4
const minimumDate = 0x0021
const localSignature = 0x04034b50
const centralSignature = 0x02014b50
const endSignature = 0x06054b50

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

// 入口打包为单文件：仅相对导入会被内联，产物不含裸模块导入（宿主沙箱只允许相对模块）。
const bundled = await esbuild.build({
  entryPoints: [path.join(pluginDir, 'code', 'main.mjs')],
  bundle: true,
  format: 'esm',
  charset: 'utf8',
  minify: false,
  legalComments: 'none',
  target: 'es2022',
  write: false,
  logLevel: 'silent'
})
let code = bundled.outputFiles[0].text
// 去掉 esbuild 生成的源文件路径注释，避免包里出现本地路径。
code = code.replace(/^(?:\/\/[^\n]*\n)+/, '')
if (/^\s*import .* from ['"][^.]/m.test(code)) {
  console.error('产物仍含裸模块导入，会被宿主沙箱判为禁止能力')
  process.exit(1)
}

const files = new Map([
  ['manifest.json', manifestBytes],
  [manifest.entry, Buffer.from(code, 'utf8')]
])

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
console.log('SHA256:', createHash('sha256').update(bytes).digest('hex'))
