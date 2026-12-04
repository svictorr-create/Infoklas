plugins { id("com.android.application") }

// ІнфоКлас ТВ — додаток для Android TV / Google TV у класі.
// Підпис релізу — тим самим ключем, що й додаток вчителя (GitHub Secrets).
val ksFile = System.getenv("INFOKLAS_KEYSTORE")
android {
    namespace = "ua.school.infoklas.tv"
    compileSdk = 35
    defaultConfig {
        applicationId = "ua.school.infoklas.tv"
        minSdk = 24          // старі ТВ-приставки на Android 7
        targetSdk = 35
        versionCode = (System.getenv("INFOKLAS_VERSION_CODE") ?: "1").toInt()
        versionName = "1.0." + (System.getenv("INFOKLAS_VERSION_CODE") ?: "0")
    }
    signingConfigs {
        if (ksFile != null) create("release") {
            storeFile = file(ksFile)
            storePassword = System.getenv("INFOKLAS_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("INFOKLAS_KEY_ALIAS") ?: "infoklas"
            keyPassword = System.getenv("INFOKLAS_KEY_PASSWORD") ?: System.getenv("INFOKLAS_KEYSTORE_PASSWORD")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (ksFile != null) signingConfigs.getByName("release") else signingConfigs.getByName("debug")
        }
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
}
