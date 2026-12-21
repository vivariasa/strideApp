import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Broker credentials live in local.properties (git-ignored), never in source —
// same rule as the STRIDE console. A fresh clone builds an app that cannot
// reach the broker until someone supplies them, which is the correct failure.
val localProps = Properties().apply {
    val file = rootProject.file("local.properties")
    if (file.exists()) file.inputStream().use { load(it) }
}
fun secret(key: String, fallback: String = "") =
    "\"${localProps.getProperty(key, fallback)}\""

android {
    namespace = "dev.stride.cast"
    compileSdk = 34

    buildFeatures { buildConfig = true }

    defaultConfig {
        applicationId = "dev.stride.cast"
        minSdk = 24
        targetSdk = 28
        versionCode = 1
        versionName = "0.1.0"

        buildConfigField("String", "MQTT_BROKER_URI", secret("mqtt.broker", ""))
        buildConfigField("String", "MQTT_USER", secret("mqtt.user"))
        buildConfigField("String", "MQTT_PASS", secret("mqtt.pass"))
        buildConfigField("String", "MQTT_PREFIX", secret("mqtt.prefix", "stride"))
        // "mi" or "km" — the household runs in miles.
        buildConfigField("String", "UNITS", secret("cast.units", "mi"))
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    lint {
        disable += "ExpiredTargetSdkVersion"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    // Plain Java Paho client, same as the console — no AndroidX.
    implementation("org.eclipse.paho:org.eclipse.paho.client.mqttv3:1.2.5")
}
