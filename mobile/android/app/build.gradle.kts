import groovy.json.JsonSlurper

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

// The avatar figure is shared with the VS Code extension of the same repository
// (Kepler/vscode-extension/media/avatar.js and its sprite mascot.webp). Both are copied into the
// assets before every build (the copies are gitignored), so the phone always draws the same figure.
// rootProject = Kepler/mobile/android, so ../../ is the repository root.
val avatarSources: List<File> = listOf("avatar.js", "mascot.webp").map { rootProject.file("../../vscode-extension/media/$it") }
val checkAvatarSource = tasks.register("checkAvatarSource") {
    val sources = avatarSources
    doLast {
        for (src in sources) {
            if (!src.isFile) {
                throw GradleException(
                    "Avatar source missing: ${src.absolutePath} — the app copies avatar.js and mascot.webp from " +
                        "vscode-extension/media in the Kepler repository; build it from a full checkout.",
                )
            }
        }
    }
}
val copyAvatar = tasks.register<Copy>("copyAvatar") {
    dependsOn(checkAvatarSource)
    from(avatarSources)
    into(layout.projectDirectory.dir("src/main/assets/avatar"))
}
tasks.named("preBuild") { dependsOn(copyAvatar) }

// Optional release signing: set all four variables to sign `assembleRelease`;
// without KEPLER_KEYSTORE_PATH the release build stays unsigned.
val keystorePath: String? = System.getenv("KEPLER_KEYSTORE_PATH")?.takeIf { it.isNotBlank() }

fun requiredEnv(name: String): String =
    System.getenv(name)?.takeIf { it.isNotBlank() }
        ?: throw GradleException("KEPLER_KEYSTORE_PATH is set, but $name is missing")

// The app carries Kepler's own version (package.json): 0.9.0 is code 900, so each release goes over the one before.
val keplerVersion = (JsonSlurper().parse(rootProject.file("../../package.json")) as Map<*, *>)["version"] as String
val keplerVersionCode = keplerVersion.split(".").map { it.toInt() }.let { (major, minor, patch) -> major * 10_000 + minor * 100 + patch }

android {
    namespace = "dev.kepler.android"
    compileSdk = 35
    buildToolsVersion = "35.0.0"

    defaultConfig {
        applicationId = "dev.kepler.android"
        minSdk = 26
        targetSdk = 35
        versionCode = keplerVersionCode
        versionName = keplerVersion
    }

    signingConfigs {
        if (keystorePath != null) {
            create("release") {
                storeFile = file(keystorePath)
                storePassword = requiredEnv("KEPLER_KEYSTORE_PASSWORD")
                keyAlias = requiredEnv("KEPLER_KEY_ALIAS")
                keyPassword = requiredEnv("KEPLER_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            ndk { abiFilters += "arm64-v8a" } // the phones of the last years; the others' speech libraries would triple the download
            signingConfigs.findByName("release")?.let { signingConfig = it }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.ui)
    implementation(libs.androidx.ui.graphics)
    implementation(libs.androidx.ui.tooling.preview)
    implementation(libs.androidx.material3)
    implementation(libs.androidx.material.icons.extended)
    implementation(libs.androidx.datastore.preferences)
    implementation(libs.okhttp)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.onnxruntime.android)
    implementation(libs.androidx.lifecycle.service)
    // Background polling for proactive messages and questions while the app is closed.
    implementation(libs.androidx.work.runtime.ktx)
    // Pairing by QR code (Google Play services' scanner: no account, no API key).
    implementation(libs.play.services.code.scanner)
    // The scanner brings an androidx.fragment older than 1.3.0, which lint refuses with the activity result API: the
    // release build failed on it (InvalidFragmentVersionForActivityResult).
    implementation(libs.androidx.fragment)

    debugImplementation(libs.androidx.ui.tooling)
    // JVM tests of the pure logic (pairing links, server URLs, the server's JSON).
    testImplementation(libs.junit)
}
