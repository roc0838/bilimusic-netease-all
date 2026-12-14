// 确定性 .bmplugin 打包器，格式与上游 packages/plugin-tools/dist/archive.js 完全一致。
import fs from 'node:fs'
import {createHash} from 'node:crypto'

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

const files = new Map([
  ['manifest.json', fs.readFileSync('_build/manifest.json')],
  ['code/main.js', fs.readFileSync('_build/code/main.js')]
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
  local.writeUInt16LE(0, 8) // storage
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
const out = 'roc0838.netease-all-1.0.0.bmplugin'
fs.writeFileSync(out, bytes)
const sha256 = createHash('sha256').update(bytes).digest('hex')
console.log('BUILT:', out, bytes.length, 'bytes')
console.log('SHA256:', sha256)
