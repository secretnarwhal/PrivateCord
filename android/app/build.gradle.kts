import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val signingProps = rootProject.file("signing/signing.properties")
    .takeIf { it.exists() }
    ?.let { file -> Properties().apply { file.inputStream().use(::load) } }

android {
    namespace = "io.github.secretnarwhal.privatecord"
    compileSdk = 36

    defaultConfig {
        applicationId = "io.github.secretnarwhal.privatecord"
        minSdk = 30
        targetSdk = 36
        versionCode = 6
        versionName = "0.5.0"
    }

    signingConfigs {
        if (signingProps != null) create("release") {
            storeFile = rootProject.file("signing/privatecord.jks")
            storePassword = signingProps.getProperty("password")
            keyAlias = "privatecord"
            keyPassword = signingProps.getProperty("password")
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
        }
        release {
            signingConfig = signingConfigs.findByName("release")
        }
    }

    buildFeatures.buildConfig = true

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin.compilerOptions.jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17

abstract class CopyBundle : DefaultTask() {
    @get:InputFiles
    abstract val bundle: ConfigurableFileCollection

    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty

    @get:Inject
    abstract val fs: FileSystemOperations

    @TaskAction
    fun run() {
        val missing = bundle.files.filterNot { it.exists() }
        if (missing.isNotEmpty()) throw GradleException("Run `pnpm buildWebStandalone --dev` in the repo root first, missing: $missing")

        fs.sync {
            from(bundle)
            into(outputDir)
        }
    }
}

val copyBundle = tasks.register<CopyBundle>("copyBundle") {
    bundle.from(rootProject.file("../dist/browser.js"), rootProject.file("../dist/browser.css"))
}

androidComponents.onVariants {
    it.sources.assets?.addGeneratedSourceDirectory(copyBundle, CopyBundle::outputDir)
}

dependencies {
    implementation("androidx.activity:activity-ktx:1.11.0")
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.webkit:webkit:1.14.0")
}
