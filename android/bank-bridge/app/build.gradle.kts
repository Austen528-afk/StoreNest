plugins {
    id("com.android.application") version "8.9.2"
    id("org.jetbrains.kotlin.android") version "2.1.20"
    id("com.google.devtools.ksp") version "2.1.20-2.0.1"
}
val queueLab = providers.gradleProperty("bridgeQueueLab").orNull == "true"
val labCert = if (queueLab) providers.environmentVariable("BRIDGE_LAB_CERT").get() else ""
require(labCert.matches(Regex("[A-Za-z0-9+/=]*")) && (!queueLab || labCert.isNotEmpty()))
android {
    buildFeatures { buildConfig = true }
    if (queueLab) sourceSets.getByName("debug").manifest.srcFile("src/queueLab/AndroidManifest.xml")
    namespace = "za.storenest.bankbridge"
    compileSdk = 35
    defaultConfig {
        applicationId = "za.storenest.bankbridge"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        minSdk = 28
        targetSdk = 35
        versionCode = 1
        versionName = "0.1"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildTypes {
        create("pilot") {
            initWith(getByName("release"))
            applicationIdSuffix = ".pilot"
            matchingFallbacks += "release"
        }
        debug {
            applicationIdSuffix = if (queueLab) ".lab" else ".debug"
            buildConfigField("String", "LAB_CERT", "\"" + labCert + "\"")
        }
    }
}
kotlin { jvmToolchain(17) }
dependencies {
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.room:room-runtime:2.7.2")
    ksp("androidx.room:room-compiler:2.7.2")
    implementation("androidx.work:work-runtime:2.10.1")
    debugImplementation("com.squareup.okhttp3:okhttp:4.12.0")
    debugImplementation("com.google.code.gson:gson:2.11.0")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("junit:junit:4.13.2")
    testImplementation("junit:junit:4.13.2")
}
