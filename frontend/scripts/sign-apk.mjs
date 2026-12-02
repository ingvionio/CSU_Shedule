import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, renameSync, rmdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

function required(name) {
  const value = process.env[name]
  if (!value) throw new Error(`Укажите ${name} для выпуска APK`)
  return value
}

function inputFile(name) {
  const path = required(name)
  if (!existsSync(path)) throw new Error(`Файл из ${name} не найден`)
  return path
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || `Команда завершилась с кодом ${result.status}`)
  return result.stdout
}

function signer(name) {
  const prefix = `APK_${name}_`
  const store = inputFile(prefix + 'KEYSTORE')
  const alias = required(prefix + 'KEY_ALIAS')
  required(prefix + 'STORE_PASSWORD')
  required(prefix + 'KEY_PASSWORD')
  return ['--ks', store, '--ks-key-alias', alias, '--ks-pass', 'env:' + prefix + 'STORE_PASSWORD',
    '--key-pass', 'env:' + prefix + 'KEY_PASSWORD']
}

inputFile('OTA_PUBLIC_KEY_FILE')
if (process.env.OTA_TEST_VERSION || (process.env.VITE_API_URL && process.env.VITE_API_URL !== 'https://iit-app.ru')) {
  throw new Error('Для выпуска APK уберите OTA_TEST_VERSION и используйте API https://iit-app.ru')
}
const previous = inputFile('APK_PREVIOUS_RELEASE')
const originalSigner = signer('ORIGINAL')
const rotatedSigner = signer('ROTATED')
const tools = required('APK_BUILD_TOOLS_DIR')
const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', 'java') : 'java'
const apksigner = (...args) => run(java, ['-jar', join(tools, 'lib', 'apksigner.jar'), ...args])
const aapt2 = join(tools, process.platform === 'win32' ? 'aapt2.exe' : 'aapt2')

function manifest(apk) {
  const match = run(aapt2, ['dump', 'badging', apk]).match(/^package: name='ru\.csu\.schedule' versionCode='(\d+)'/m)
  if (!match) throw new Error('APK должен иметь applicationId ru.csu.schedule')
  return Number(match[1])
}

function fingerprints(apk) {
  return [[24, 32], [33, 36]].map(([min, max]) => {
    const result = apksigner('verify', '--print-certs', '--min-sdk-version', String(min), '--max-sdk-version', String(max), apk)
    const hashes = [...result.matchAll(/^Signer (?:#\d+|\(minSdkVersion=(\d+), maxSdkVersion=(\d+)\)) certificate SHA-256 digest: ([0-9a-f]{64})/gm)]
      .filter((match) => !match[1] || (Number(match[1]) <= min && Number(match[2]) >= max))
    if (hashes.length !== 1) throw new Error(`Не удалось определить подпись APK для Android API ${min}–${max}`)
    return hashes[0][3]
  })
}

const previousCode = manifest(previous)
const expected = fingerprints(previous)
if (expected[0] === expected[1]) throw new Error('Укажите опубликованный APK с ротацией подписи начиная с Android 13')

if (!process.argv.includes('--check')) {
  const output = fileURLToPath(new URL('../android/app/build/outputs/apk/release/', import.meta.url))
  const input = join(output, 'app-release-unsigned.apk')
  const code = manifest(input)
  if (code <= previousCode) throw new Error(`versionCode новой сборки должен быть выше ${previousCode}`)
  const temp = mkdtempSync(join(output, '.signing-'))
  const signed = join(temp, 'app-release.apk')
  try {
    apksigner('sign', ...originalSigner, '--next-signer', ...rotatedSigner,
      '--lineage', previous, '--rotation-min-sdk-version', '33', '--v4-signing-enabled', 'false',
      '--out', signed, input)
    if (fingerprints(signed).some((hash, index) => hash !== expected[index])) {
      throw new Error('Подписи новой сборки отличаются от опубликованного APK')
    }
    renameSync(signed, join(output, 'app-release.apk'))
    console.log(`APK с versionCode ${code} подписан и проверен для обеих групп версий Android`)
  } finally {
    if (existsSync(signed)) unlinkSync(signed)
    rmdirSync(temp)
  }
}
