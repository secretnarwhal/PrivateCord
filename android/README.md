# PrivateCord for Android

Discord's website in a WebView, with the PrivateCord web build injected, plus native chat bubbles for direct messages. Needs Android 11 or newer.

## Building

Requires JDK 17+ and the Android SDK (`ANDROID_HOME`).

```sh
pnpm buildWebStandalone --dev
cd android
./gradlew assembleRelease
```

The APK ends up in `app/build/outputs/apk/release`.

### Signing

Release builds are signed if `signing/privatecord.jks` and `signing/signing.properties` (`password=...`) exist. Both are ignored by git and must never be committed. Android only installs an update if it is signed with the same key as the installed version, so keep a backup.

Increase `versionCode` in `app/build.gradle.kts` for each release.

## How it works

- `app.js` and `dist/browser.js` run before any of Discord's own code.
- `Session` holds the main Discord client. `ConnectionService` keeps it connected in the background.
- The `DMBubbles` plugin (`src/plugins/dmBubbles.browser`) reports new direct messages to `Bridge`, and `Bubbles` posts them as conversation notifications with a bubble attached.
- The `MobileLayout` plugin (`src/plugins/mobileLayout.browser`) makes the website look and work like the Discord app for phones: the Messages list with previews, the profile bar, swiping, and its own screens and sheets for friends, new messages, notifications, search, channel details and the account (`overlays.tsx`, `ui.tsx`). `menus.tsx` sorts Discord's menus the way the app does, `settings/` replaces the pages of the user settings, and `server/` those of servers, channels, roles, notifications and invites. Pages without a replacement show Discord's own content below the app's header. It also tells `Bridge` which color to use behind the system bars.
- `BubbleActivity` is the chat inside of a bubble. Each one is its own Discord client, locked to its chat by `DMBubbles`. Opening anything else sends `expand` to `Bridge`, which collapses the bubble and continues in `MainActivity`.
