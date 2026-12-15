plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.shadowbridge.android"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.shadowbridge.android"
        minSdk = 24
        targetSdk = 34
        versionCode = 1
        versionName = "3.0.0"

        ndk {
            // 仅保留主流 arm64-v8a，显著压缩 APK 体积
            abiFilters += listOf("arm64-v8a")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            // 使用默认 debug keystore 自动签名，确保可直接下载安装到 Android 手机
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    packaging {
        jniLibs {
            // 允许从 nativeLibraryDir 直接执行 libmihomo.so，兼容 Android 10+ W^X 限制
            useLegacyPackaging = true
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.11.0")
    implementation(files("libs/hev-socks5-tunnel.aar"))
}
