plugins {
    id("com.android.application") version "8.9.2"
    id("org.jetbrains.kotlin.android") version "2.1.20"
    id("com.google.devtools.ksp") version "2.1.20-1.0.32"
}
android {
    namespace = "za.storenest.bankbridge"
    compileSdk = 35
    defaultConfig {
        applicationId = "za.storenest.bankbridge"
        minSdk = 28
        targetSdk = 35
        versionCode = 1
        versionName = "0.1"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildTypes { debug { applicationIdSuffix = ".debug" } }
}
kotlin { jvmToolchain(17) }
dependencies {
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.room:room-runtime:2.7.2")
    ksp("androidx.room:room-compiler:2.7.2")
    implementation("androidx.work:work-runtime:2.10.1")
    debugImplementation("com.google.code.gson:gson:2.11.0")
    testImplementation("junit:junit:4.13.2")
}
