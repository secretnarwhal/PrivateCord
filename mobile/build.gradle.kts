import com.android.build.api.dsl.LibraryExtension

plugins {
    id("com.android.library") version "9.1.1" apply false
    // The Kotlin version that the API was made with
    id("org.jetbrains.kotlin.android") version "2.4.10" apply false
}

// These share the code for files, links and encryption
val encryptionPlugins = setOf("encrypt-dms", "secure-chats")

subprojects {
    if (!file("src/main").isDirectory) return@subprojects
    apply(plugin = "com.android.library")

    extensions.configure<LibraryExtension> {
        namespace = "privatecord." + name.replace("-", "")
        compileSdk = 36
        defaultConfig { minSdk = 24 }
        if (name in encryptionPlugins) sourceSets.named("main") { kotlin.directories += "$rootDir/shared/kotlin" }
        compileOptions {
            sourceCompatibility = JavaVersion.VERSION_17
            targetCompatibility = JavaVersion.VERSION_17
        }
    }

    // Libraries that Valenced doesn't have, so they are in the plugin
    val bundled = configurations.create("bundled")
    configurations.named("compileOnly") { extendsFrom(bundled) }
    tasks.register<Sync>("copyLibraries") {
        from(bundled)
        into(layout.buildDirectory.dir("libraries"))
    }

    dependencies {
        if (name == "secure-chats") add("bundled", "com.google.zxing:core:3.5.3")
        // Valenced has this at runtime
        add("compileOnly", "app.valenced:api:1.1.0")
        add("compileOnly", "de.robv.android.xposed:api:82")
    }
}
