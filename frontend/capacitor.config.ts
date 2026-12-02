import { createPublicKey } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { CapacitorConfig } from '@capacitor/cli'

const publicKeyFile = process.env.OTA_PUBLIC_KEY_FILE
const key = publicKeyFile ? createPublicKey(readFileSync(publicKeyFile)) : null
if (key && (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails?.modulusLength !== 2048)) {
  throw new Error('Для Capgo нужен открытый ключ RSA 2048')
}
const testVersion = process.env.OTA_TEST_VERSION
if (testVersion && (!key || !/^0\.0\.0\+[0-9a-f]{24}$/.test(testVersion))) {
  throw new Error('Для тестового OTA укажите версию сборки и открытый ключ')
}

const config: CapacitorConfig = {
  appId: 'ru.csu.schedule',
  appName: 'Расписание ИИТ',
  webDir: 'dist-android',
  server: {
    androidScheme: 'https',
    appStartPath: '/downloads/android-start.html',
  },
  plugins: {
    SystemBars: { initialViewportFitValueHint: 'cover' },
    PushNotifications: { presentationOptions: [] },
    CapacitorUpdater: {
      autoUpdate: 'off',
      updateUrl: 'https://iit-app.ru/api/v1/android-ota/latest',
      channelUrl: '',
      statsUrl: '',
      allowPreview: false,
      allowSetDefaultChannel: false,
      publicKey: key?.export({ format: 'pem', type: 'pkcs1' }).toString() ?? '',
      defaultChannel: testVersion ? `test-${testVersion}` : '',
      autoDeleteFailed: false,
    },
  },
}

export default config
