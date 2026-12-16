plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// CI stamps these (see .github/workflows/hub-apk.yml); local builds use the defaults.
val hubVersionName = (project.findProperty("hubVersionName") as String?) ?: "1.0.0"
val hubVersionCode = ((project.findProperty("hubVersionCode") as String?) ?: "1").toInt()

android {
    namespace = "com.tanush.stashr.hub"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.tanush.stashr.hub"
        minSdk = 26
        targetSdk = 35
        versionCode = hubVersionCode
        versionName = hubVersionName
        // A side-by-side test copy (e.g. -PhubIdSuffix=.litest) that can be installed next to the real, release-signed app.
        (project.findProperty("hubIdSuffix") as String?)?.let { applicationIdSuffix = it }
        // The friend's copy (-PhubFriend=true): its own package, applies to jobs and shows the counts, nothing of the home.
        val friend = (project.findProperty("hubFriend") as String?) == "true"
        if (friend) applicationIdSuffix = ".jobs"
        buildConfigField("boolean", "FRIEND", friend.toString())
        // Tablets are ARM: the wake word's ONNX Runtime ships for every CPU, which would make the app ~120 MB.
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }
        // Local test build (e.g. -PlocalServer=http://127.0.0.1:8000 with `adb reverse tcp:8000 tcp:8000`): the Hub talks to that
        // server only, never to a deployed one, and plain http is allowed for it.
        val localServer = (project.findProperty("localServer") as String?)?.trim()?.trimEnd('/')?.takeIf { it.isNotEmpty() }
        if (localServer != null) {
            buildConfigField("String", "DEFAULT_SERVER", "\"$localServer\"")
            buildConfigField("String", "DEFAULT_SERVER2", "\"$localServer\"")
            buildConfigField("String", "DEFAULT_SERVERS", "\"$localServer\"")
        } else if (friend) {
            for (n in listOf("DEFAULT_SERVER", "DEFAULT_SERVER2", "DEFAULT_SERVERS")) buildConfigField("String", n, "\"https://api.130-210-11-74.sslip.io\"")
        } else {
            buildConfigField("String", "DEFAULT_SERVER", "\"https://password-manager-server-xxdr.onrender.com\"")
            buildConfigField("String", "DEFAULT_SERVER2", "\"https://password-manager-server-g305.onrender.com\"")
            buildConfigField("String", "DEFAULT_SERVERS", "\"https://api.130-210-11-74.sslip.io,https://password-manager-server-xxdr.onrender.com,https://password-manager-server-g305.onrender.com,https://password-manager-server-10od.onrender.com,https://stashr-home-automation.onrender.com,https://stashr-home-automation-gk9p.onrender.com\"")
        }
        buildConfigField("boolean", "LOCAL_ONLY", (localServer != null).toString())
        manifestPlaceholders["cleartext"] = (localServer != null).toString()
    }
    buildFeatures { buildConfig = true }
    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    testOptions { unitTests.isReturnDefaultValues = true }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.fromTarget("17")
    }
}

dependencies {
    val camerax = "1.4.2"
    implementation("androidx.core:core-ktx:1.15.0")
    // On-device text recognition (bundled model, offline): reads Easy Apply labels LinkedIn draws but does not expose.
    implementation("com.google.mlkit:text-recognition:16.0.1")
    // Qwen3-0.6B INT4 runtime. Model weights download to filesDir on first use and are not bundled in the APK.
    implementation("com.google.ai.edge.litertlm:litertlm-android:0.19.0")
    implementation("androidx.lifecycle:lifecycle-service:2.8.7")
    implementation("androidx.work:work-runtime-ktx:2.10.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    // "Hey Jarvis" on the device: openWakeWord's models run with ONNX Runtime (voice/WakeWord.kt).
    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.20.0")
    // Jarvis's streamed voice: ExoPlayer starts after ~150 ms of audio (MediaPlayer buffered seconds of a stream first).
    implementation("androidx.media3:media3-exoplayer:1.4.1")
    implementation("androidx.camera:camera-core:$camerax")
    implementation("androidx.camera:camera-camera2:$camerax")
    implementation("androidx.camera:camera-lifecycle:$camerax")
    implementation("androidx.camera:camera-video:$camerax")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
