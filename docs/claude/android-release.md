# Релізна збірка Android (Google Play)

CI (`.github/workflows/deploy.yml`, job `build-android`) завжди збирає debug APK. Підписаний AAB для Google Play
збирається **лише коли в секретах репо є ключ** — інакше крок пропускається.

## Що зробити один раз (власник)
1. **Ідентифікатор застосунку.** Зараз `com.id4drive.app` (android/app/build.gradle) і `pro.drivepad.app` (capacitor.config.json) —
   назви старих проєктів. Після першої публікації в Google Play змінити його НЕМОЖЛИВО, тож обрати остаточний до публікації.
2. **Ключ підпису** (зберегти файл і паролі в надійному місці — без них не вийде оновити застосунок):
   `keytool -genkeypair -keystore juno-release.jks -alias juno -keyalg RSA -keysize 2048 -validity 10000`
3. **Секрети репо** (GitHub → Settings → Secrets and variables → Actions):
   - `ANDROID_KEYSTORE_BASE64` — вміст `base64 -w0 juno-release.jks`
   - `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` (`juno`), `ANDROID_KEY_PASSWORD`
4. Після наступного деплою AAB буде в артефактах запуску: `juno-release-aab`.

## Як це влаштовано
- `versionCode` = номер запуску CI (`github.run_number`, завжди зростає), `versionName` = версія з `src/version.js`.
- Без змінних середовища збірка поводиться як раніше (versionCode 1, без підпису).
- `android/maven-mirror.gradle` — у CI Maven Central інколи віддає 429; init-скрипт підміняє його офіційним дзеркалом Google.
- Локально: потрібні Android SDK (platform 36, build-tools 36), далі в `android/`:
  `ANDROID_KEYSTORE_FILE=… ANDROID_KEYSTORE_PASSWORD=… ANDROID_KEY_ALIAS=… ANDROID_KEY_PASSWORD=… ./gradlew bundleRelease --init-script maven-mirror.gradle`
