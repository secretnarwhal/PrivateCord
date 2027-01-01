# PrivateCord for Android

PrivateCord's plugins for the real Discord app, on top of [Valenced](https://valenced.app), the successor of Kettu.

| Plugin         | What it does                                                                                                   |
| -------------- | -------------------------------------------------------------------------------------------------------------- |
| SecureChats    | Encrypts direct messages and groups without a password, like on desktop. Start in the tray or with `/secure`     |
| EncryptDMs     | Encrypts messages and files with a key that you share with others. Set it in the tray or with `/encrypt`       |
| GhostMessages  | `/ghost`, a prefix or a mode for messages that delete themselves right after they arrive                       |
| GifVault       | Folders, names, tags, search and sorting for your favorite GIFs. Hold a GIF or a folder in the GIF picker      |
| Edit Locally   | Hold any message to change its text, only for you. MessageEditor on desktop                                    |
| Chat Tray      | A tray in the chat bar with GIFs, stickers, gifts and the switches of the other plugins. Buttons can be pinned |
| Translate      | Translates a message, or everything that you send or get, with Google Translate                                |
| DM Bubbles     | Floating chat bubbles for direct messages and groups, one per chat. Needs Android 12 or newer                  |
| More Reactions | A second row of your most used reactions when you hold a message                                               |
| Voice Preview  | Listen to a voice message before you send or delete it                                                         |

Valenced already has a silent typing plugin and a message logger.

## Install

1. Install [Valenced Manager](https://github.com/Valenced/valenced-manager/releases/latest), open it and press Install. This adds a second Discord app next to the normal one
2. Log in, then go to Settings > Valenced > Plugins and open the advanced settings
3. Add this repository URL: `https://raw.githubusercontent.com/secretnarwhal/PrivateCord/claude/dreamy-gates-gyzzmo/mobile/repo/index.json`
4. Install the plugins from the plugin browser

The ZIP files in [`repo`](repo) can also be installed one by one.

## Chat bubbles

1. In DM Bubbles' settings, open Android's bubble settings and choose "All conversations can bubble"
2. Every new message in a DM or group then comes with a bubble that shows how many are unread, also while you're in another chat in the app. To open one yourself, press the bubble button at the top of the chat

A bubble only has its own chat. Whatever leaves that chat opens in the full app, and so does the button at the top of the bubble.

## Your GifVault from desktop

1. On desktop, open Vencord's Cloud settings and turn on Cloud Integrations and Settings Sync
2. On your phone, open GifVault's settings and turn on Sync with Vencord's cloud

Your phone then syncs when you open your favorites and after you change something. Desktop does when you open your favorites, and uploads a few seconds after a change. If both changed the same folder or GIF, the newest change wins. Only GifVault's part of your settings is used and changed.

Without the cloud, press Copy vault in GifVault's settings on desktop and send it to yourself. Copy that message on your phone, or the link to its file, and press Paste vault there.

## Secure chats

One of you presses Start secure chat, and your plugins agree on a key by themselves. To be sure that nobody is in between, compare the codes in person or in a call.

SecureChats and EncryptDMs can both be on. EncryptDMs leaves the chats alone that SecureChats encrypts, and still shows your old messages there.

To use the same chats on your phone and computer, press Link phone in SecureChats on your computer and scan the codes with the plugin on your phone. Don't show them to anybody, they have your keys.

If you lose your phone, your keys are gone too. You can save a backup with a password in the settings.

## Files and links in encrypted chats

Files are encrypted before they are uploaded, in the same format as on desktop. Discord still sees their size, and whether they are a spoiler. Voice messages are sent as a file, and look like a voice message again on a phone with this plugin.

Discord can't make previews of links that it can't read, so your phone loads them. The site can see your IP address then, so only well-known sites have previews unless you turn them on for every site in the settings.

## What can't be encrypted yet

- Files can have up to 64 MB. Received ones over 25 MB are only downloaded once you tap them
- Stickers, polls and invites are sent unencrypted
- Notifications and previews in the chat list show the encrypted text

## Build

This needs JDK 17 or newer, the Android SDK (`ANDROID_HOME`), and `pnpm install` in the root of this repository. The API of Valenced has to be in the local Maven repository: run `./gradlew publishToMavenLocal` in a clone of [Valenced](https://github.com/Valenced/valenced).

```sh
node build.mjs       # builds the repository that phones install from
node build.mjs --dev # builds unminified ZIPs into build/dev
```

Increase the version in a plugin's `manifest.json` to have phones update it.
