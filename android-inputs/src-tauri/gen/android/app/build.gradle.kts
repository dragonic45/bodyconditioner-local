import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}
// This source tree ships only the isolated LAN application.
// Reject overrides and missing settings before any Android variant is built.
val staffPrivateInPlace = providers.gradleProperty("bcStaffPrivateInPlace").orNull == "true"
val fieldVisitDevelopment = providers.gradleProperty("bcFieldVisitDevelopment").orNull == "true"
val localOnly = providers.gradleProperty("bcLocalOnly").orNull?.toBooleanStrict() ?: false
require(localOnly) { "The local distribution requires bcLocalOnly=true" }
require(!localOnly || (!staffPrivateInPlace && !fieldVisitDevelopment)) {
    "Local LAN builds must use a separate application ID"
}
require(!fieldVisitDevelopment || !staffPrivateInPlace) { "Field visit development requires a separate Android application ID" }

android {
    compileSdk = 36
    namespace = "kr.co.bodyconditioner.charting.demo"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        buildConfigField("boolean", "BC_LOCAL_ONLY", localOnly.toString())
        manifestPlaceholders["bcDensityConfig"] = if (localOnly) "|density" else ""
        manifestPlaceholders["bcAppLabel"] = if (localOnly) "바디컨디셔너 로컬" else if (fieldVisitDevelopment) "@string/field_visit_dev_name" else "@string/app_name"
        manifestPlaceholders["bcActivityLabel"] = if (localOnly) "바디컨디셔너 로컬" else if (fieldVisitDevelopment) "@string/field_visit_dev_name" else "@string/main_activity_title"
        applicationId = "kr.co.bodyconditioner.charting.demo"
        minSdk = 24
        targetSdk = 36
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1125").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "0.3.70")
    }
    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".local.debug"
            manifestPlaceholders["usesCleartextTraffic"] = "false"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            if (localOnly) applicationIdSuffix = ".local"
            else if (fieldVisitDevelopment) applicationIdSuffix = ".fieldvisitdev"
            else if (staffPrivateInPlace) applicationIdSuffix = ".debug"
            isDebuggable = false
            isJniDebuggable = false
            isMinifyEnabled = true
            proguardFiles(
                *fileTree(".") { include("**/*.pro") }
                    .plus(getDefaultProguardFile("proguard-android-optimize.txt"))
                    .toList().toTypedArray()
            )
        }
    }
    kotlinOptions {
        jvmTarget = "1.8"
    }
    buildFeatures {
        buildConfig = true
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    // Android's local JVM tests otherwise expose only the throwing org.json stubs.
    testImplementation("org.json:json:20240303")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    testImplementation("com.squareup.okhttp3:okhttp-tls:4.12.0")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = "tauri.build.gradle.kts")
