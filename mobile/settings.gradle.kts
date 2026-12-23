pluginManagement {
    repositories {
        google()
        mavenCentral()
    }
}

dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
        // Valenced's plugin API, see the readme
        mavenLocal()
    }
}

rootProject.name = "privatecord-mobile"

// The plugins with native code
include(":plugins:encrypt-dms")
