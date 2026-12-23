# PrivateCord for Android

PrivateCord's plugins for the real Discord app, on top of [Valenced](https://valenced.app), the successor of Kettu.

| Plugin        | What it does                                                                                                   |
| ------------- | -------------------------------------------------------------------------------------------------------------- |
| EncryptDMs    | Encrypts what you send, with the same format and keys as on desktop. `/encrypt` in a chat sets its key          |
| GhostMessages | `/ghost`, a prefix or a mode for messages that delete themselves right after they arrive                       |

Valenced already has a silent typing plugin and a message logger.

## Install

1. Install [Valenced Manager](https://github.com/Valenced/valenced-manager/releases/latest), open it and press Install. This adds a second Discord app next to the normal one
2. Log in, then go to Settings > Valenced > Plugins and open the advanced settings
3. Add this repository URL: `https://raw.githubusercontent.com/secretnarwhal/PrivateCord/claude/dreamy-gates-gyzzmo/mobile/repo/index.json`
4. Install the plugins from the plugin browser

The ZIP files in [`repo`](repo) can also be installed one by one.

## What EncryptDMs can't do yet

- Attachments aren't encrypted, so sending them is refused while encryption is on. Voice messages, stickers, polls and invites are sent unencrypted
- Notifications and previews in the chat list show the encrypted text
- Keys aren't synced with desktop. Set them again with `/encrypt`

## Build

This needs JDK 17 or newer, the Android SDK (`ANDROID_HOME`), and `pnpm install` in the root of this repository. The API of Valenced has to be in the local Maven repository: run `./gradlew publishToMavenLocal` in a clone of [Valenced](https://github.com/Valenced/valenced).

```sh
node build.mjs       # builds the repository that phones install from
node build.mjs --dev # builds unminified ZIPs into build/dev
```

Increase the version in a plugin's `manifest.json` to have phones update it.
