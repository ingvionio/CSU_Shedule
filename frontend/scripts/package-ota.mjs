import { constants, createCipheriv, createHash, createPrivateKey, privateEncrypt, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'

const root = fileURLToPath(new URL('../dist-android/', import.meta.url))
const privateKeyFile = process.env.OTA_PRIVATE_KEY_FILE
const codes = process.env.OTA_VERSION_CODES ?? ''
if (!privateKeyFile || !/^\d+(,\d+)*$/.test(codes)) {
  throw new Error('Укажите OTA_PRIVATE_KEY_FILE и список OTA_VERSION_CODES через запятую')
}
const versionCodes = [...new Set(codes.split(',').map(Number))]
if (versionCodes.some((code) => !Number.isInteger(code) || code < 1 || code > 2_100_000_000)) {
  throw new Error('Некорректный versionCode Android')
}
const metadata = JSON.parse(await readFile(join(root, 'build-version.json'), 'utf8'))
if (metadata.platform !== 'apk' || metadata.apiUrl !== 'https://iit-app.ru' || !/^0\.0\.0\+[0-9a-f]{24}$/.test(metadata.version)) {
  throw new Error('Требуется Android-сборка для https://iit-app.ru')
}
const key = createPrivateKey(await readFile(privateKeyFile))
if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails?.modulusLength !== 2048) {
  throw new Error('Для Capgo нужен закрытый ключ RSA 2048')
}

async function collect(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const result = Object.create(null)
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) result[entry.name] = await collect(path)
    if (entry.isFile()) result[entry.name] = await readFile(path)
  }
  return result
}

const files = await collect(root)
if (!files['index.html'] || !files.downloads?.['android-start.html'] || files['sw.js']) {
  throw new Error('Сборка Android не содержит локальный стартовый экран или содержит service worker')
}
const archive = zipSync(files, { level: 6 })
const sign = (data) => privateEncrypt({ key, padding: constants.RSA_PKCS1_PADDING }, data)
const iv = randomBytes(16)
const sessionKey = randomBytes(16)
const cipher = createCipheriv('aes-128-cbc', sessionKey, iv)
const encrypted = Buffer.concat([cipher.update(archive), cipher.final()])
const digest = createHash('sha256').update(archive).digest()
const manifest = {
  version: metadata.version,
  version_codes: versionCodes,
  checksum: sign(digest).toString('hex'),
  session_key: `${iv.toString('base64')}:${sign(sessionKey).toString('base64')}`,
  archive_sha256: createHash('sha256').update(encrypted).digest('hex'),
}
const output = fileURLToPath(new URL('../ota-artifacts/', import.meta.url))
await mkdir(output, { recursive: true })
const release = join(output, manifest.version)
const temporary = await mkdtemp(join(output, '.bundle-'))
try {
  await writeFile(join(temporary, `${manifest.version}.zip`), encrypted)
  await writeFile(join(temporary, 'release.json'), JSON.stringify(manifest, null, 2) + '\n')
  await rename(temporary, release)
} finally {
  await rm(temporary, { recursive: true, force: true })
}
console.log(`Подготовлен релиз ${manifest.version}: ${release}`)
