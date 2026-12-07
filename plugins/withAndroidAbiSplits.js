/**
 * Config plugin: build one APK per CPU architecture in addition to the
 * universal APK, instead of only a universal APK that bundles native
 * libraries for all four ABIs (armeabi-v7a, arm64-v8a, x86, x86_64).
 *
 * Most phones are arm64-v8a, so the per-ABI APK is several MB smaller than
 * the universal one. `universalApk` stays true so the currently live
 * workflow (.github/workflows/android-build.yml) keeps publishing
 * `app-release.apk`; the per-ABI `app-<abi>-release.apk` files are picked
 * up by the updated workflow (same path) once it is added to the repo.
 * Note: workflow files cannot be pushed through the GitHub App API
 * (403, missing workflows permission), so that file must be added
 * manually — see the task report.
 *
 * This only edits the generated android/app/build.gradle during prebuild;
 * the generated android/ directory itself stays out of the repo (CNG).
 */
const { withAppBuildGradle } = require('@expo/config-plugins');

const SPLITS_BLOCK = `
    splits {
        abi {
            enable true
            reset()
            include 'armeabi-v7a', 'arm64-v8a', 'x86', 'x86_64'
            universalApk true
        }
    }
`;

function withAndroidAbiSplits(config) {
  return withAppBuildGradle(config, (config) => {
    const buildGradle = config.modResults.contents;

    if (buildGradle.includes('splits {')) {
      return config;
    }

    const anchor = '    defaultConfig {';

    if (!buildGradle.includes(anchor)) {
      throw new Error(
        "[withAndroidAbiSplits] Could not find 'defaultConfig {' in android/app/build.gradle",
      );
    }

    config.modResults.contents = buildGradle.replace(anchor, `${SPLITS_BLOCK}\n${anchor}`);
    return config;
  });
}

module.exports = withAndroidAbiSplits;
