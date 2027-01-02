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
        maven("https://api.xposed.info/")
    }
}

rootProject.name = "privatecord-mobile"

// The plugins with native code
include(":plugins:dm-bubbles", ":plugins:encrypt-dms", ":plugins:secure-chats", ":plugins:voice-preview")
