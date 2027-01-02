# SecureChats protocol

How the SecureChats plugins agree on keys and encrypt messages. Every platform has to follow this exactly:

| Platform | Code |
| --- | --- |
| Desktop (Vencord) and Android (Valenced) | [`protocol`](protocol), shared by both |
| Aliucord | Kotlin, has to pass the same vectors |
| iOS | Separate port, has to pass the same vectors |

[`protocol/vectors.json`](protocol/vectors.json) has an example of everything, with all secrets. [`protocol/xwingVectors.json`](protocol/xwingVectors.json) are the official vectors of X-Wing. To write a port, start with [Porting](#porting) at the end.

The messages are version 2 of what the EncryptDMs plugin sends. Version 1 is encrypted with a password that people share, and stays a plugin of its own. The labels for keys still have its name.

## What it protects

- Discord, and anybody who records the chat, can't read messages. That stays true if X25519 is broken by a quantum computer, or if ML-KEM turns out to be weak, but not both.
- If Discord gives a wrong key at the very first exchange, both sides see different safety codes. **Before the codes are compared nobody can know**, so the UI says "Encrypted", not "Verified".
- After the first exchange, nobody who doesn't have the current key or the `LINK KEY` can replace the key without a warning.
- Somebody who steals the current key, but then only records the chat, is locked out again by the next rotation.

What it doesn't protect:

- Who writes with whom, when, how much, and that this plugin is used. File sizes are visible too.
- Devices that are hacked, or other plugins. Everything that is readable on the device can be stolen from it, including old keys.
- Somebody who steals the keys **and** can post as the user, or is Discord, can take part in the next rotation. The safety code then differs from the other side's. Compare it again if in doubt.
- Linked devices share one key. If a device is stolen, unlink it (see below). Until then it can read newer keys too.
- **If a device is stolen that is still logged in to Discord, change the Discord password first**, because that logs it out. To the others it is the real person, so nothing here locks it out everywhere:
  - Somebody who lets in the new device only stops using the old key themselves. Every other member still gives copies of new group keys to the old device, until the new one finished an exchange with that member. Then there is a warning, and that member gives no more copies before they decided. Removing the person first doesn't change that, because the others still have the old key with them.
  - Whoever let in the new device, and has a secure 1:1 chat with that person, is asked who is real each time the old device rotates the key of that chat (see "Replaced key").
- In a group, members can pretend to be another member if Discord helps them. Discord's own sender check is what prevents that normally. That includes the first exchange between two members that somebody else let in. Comparing codes shows it.
- Discord can show group keys that nobody made. They let nobody in, but they can keep somebody from writing for a minute, or take somebody out, who then has to ask again. If that goes on for long enough, everybody can lose the key. Then somebody has to start again, which the UI offers after a day without an answer.
- **Who left a group is what Discord says.** It can make up that somebody left or was added, and then that person is out and has to be let in again. That is only annoying. It can also hide that somebody left and came back, or who was removed by a GROUP_KEY. Then a device that saw neither still thinks that they are in. This can spread to other members later: that device also gives the removed person copies of new group keys, and others may take such a key. That can also happen to a device that saw the removal, if Discord hides a later key from it: the next one then replaces a key that it doesn't know, so its list counts.
- **The messages of Discord about who left or was added can't be deleted or edited by members, but a GROUP_KEY can.** Somebody who was removed can delete the GROUP_KEY that let in whoever removed them. A device that was offline then can't know if the key that removed them belongs to its chat. So it sends nothing, and the user chooses (see "Which chat is the right one").
- If Discord repeats an own REPLY, there is a warning about another device. If the user accepts a new key there and nobody else has a key with that member, the two can't connect by themselves anymore: the proof needs a group key that the member can't open. Nothing is readable for others then, but the two can't read each other. The UI shows that they aren't connected, and removing them and letting them in again helps.
- Discord can hide that a message was edited. Then somebody who was removed can put a GROUP_KEY into an own message from before that, but only for devices that read the chat for the first time or were offline.
- Discord can show different things to different people. The rules below give the same result on every device only if all of them read the same messages.
- **Joining a group is like the first exchange of a 1:1 chat: before codes are compared, Discord can be in between.** It can change a JOIN, or make one up in the name of somebody, and a member who taps "Let in" then lets in Discord. It can also answer a JOIN before the real members do, and so put a newcomer into a group of its own. That one can look like the real one, but nothing of the real one can be read there. The codes differ in both cases.
- **The list of who can read is only what the maker of the key says.** The UI shows who was let in, not who has the key.
- **Whoever is in can pass on everything:** let in anybody, or share the keys and messages in any other way. That includes somebody who was removed, for the time before that.
- The copies in a GROUP_KEY aren't part of its key id. Discord can leave them out or break them. Then they are asked for again, but nobody gets a wrong key that way, because the key has to fit the commitment.
- Discord can hide messages, so it can keep a chat from getting new keys, or block it. The UI says so when a key is older than 30 days. By showing a message as somebody else's it can also cause a warning for nothing. It never gets a key that way.
- Discord can swap files between messages of the same person and key. Texts and files have the time that they were sent at, and the UI shows it if it's more than 10 minutes off.

## Basics

- Numbers are big endian. `u8`, `u16`, `u32`, `u48`, `u64` have that many bits. User, channel and message ids are `u64`. Times are `u48`, milliseconds since 1970.
- `a || b` joins bytes. `[n]` is n bytes.
- `LABEL(name)` = `u8 length || "PrivateCord EncryptDMs v2 " + name` as UTF-8, where length counts the bytes of the text.
- `HASH(name, data)` = SHA-256(`LABEL(name) || data`)
- `KDF(secret, name, context = empty, length = 32, salt = 32 zero bytes)` = HKDF-SHA-256 with `info = LABEL(name) || context`
- `MAC(key, data)` = HMAC-SHA-256, 32 bytes. Compare them in constant time.
- `SEAL(key, plain, aad)` = `nonce [12] || AES-256-GCM ciphertext || tag [16]`. The nonce is random.
- X-Wing is [draft-connolly-cfrg-xwing-kem](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/): ML-KEM-768 + X25519. Private key (seed) 32 bytes, public key 1216, ciphertext 1120, shared secret 32. Always use an established library. If it only has ML-KEM-768 and X25519, combining them as in section 5 of the draft is fine, as long as `xwingVectors.json` passes. Public keys that the library calls invalid, and X25519 results that are all zeros, end the handshake.
- All random bytes come from the system's secure generator.

### Messages in the chat

Every message is standard base64 with padding, at most 2000 characters. Decoding has to be strict: encoding the result has to give the same text again. This is the long form. It is posted in the short form, or hidden in another text, see below.

| Bytes | |
| --- | --- |
| 6 | `3e b8 af 0c cb f6`, so the long form always starts with `PrivDMv2` |
| u8 | Type |

| Type | | In the chat |
| --- | --- | --- |
| `0x01` | Text | Shown |
| `0x10` | INIT | Hidden |
| `0x11` | REPLY | Hidden |
| `0x12` | CONFIRM | Hidden |
| `0x13` | REQUEST | Hidden |
| `0x20`, `0x21` | Group keys of SecureChats 1.0 and 1.1 | Hidden, and ignored |
| `0x22` | PAIR | Hidden |
| `0x23` | GROUP_KEY | Hidden |
| `0x24` | GROUP_SHARE | Hidden |
| `0x25` | GROUP_HISTORY | Hidden |
| `0x26` | JOIN | Hidden |
| `0x30` | DEVICES | Hidden |

Everything from `0x10` is hidden, also unknown types, and is always posted without a phrase. If it comes with an invisible text instead, it still counts, but it is shown: people without the plugin see the phrase around it, so the user has to see it too. An unknown type below that is shown as "Made by a newer version of SecureChats". Extra or missing bytes, unknown flags, a password check that isn't zeros without its flag, and wrong MACs make a message invalid, and **an invalid message changes nothing**. The one exception is a GROUP_KEY whose copies can't be opened, see there.

**A hidden message that was ever edited is ignored**, in DMs and groups, also if it was read before the edit and is loaded again. Discord keeps the place of an edited message in the chat, so somebody who was removed could turn one from before that into a GROUP_KEY. A message counts as edited if Discord gives a time for that: `edited_timestamp` from its servers, `editedTimestamp` in its client. It has none when Discord adds a preview of a link, and hidden messages have no links anyway. Messages of type `0x01` can be edited.

Anything else is the password format of version 1, or not encrypted. Version 1 plugins show a version 2 message as it is, and Android 1.3.0 marks the long form "not decrypted".

### Short form

**Read both forms, and always post the short one.** Messages in the long form stay readable forever, and can be sent again or edited, which then posts the short form. Only the text in the chat is different: the bytes, hashes and everything that is authenticated are the same in both.

- Replace `PrivDMv2` at the start with `.`, and leave out the `=` at the end.
- REQUEST, GROUP_HISTORY, ROLES and DEVICES always end with `==` after that, also if the long form has less of it. Apart from that only their length could be checked, and then a word like `.EwThatIsSoLong` would be a REQUEST.
- Post the long form if reading the short one doesn't give the same message again. That is the case for types that aren't in the table below, for key numbers from 65536, and for the rare message without any digit, which is about 1 in 30,000 of the shortest texts. **A new type has to be posted in the long form** until every version knows it, because others would show it.

People write texts that start with a dot, and those may never be hidden or count as encrypted. So a text is a short message only if all of this is true, and a normal text if not:

1. All of it matches `\.[A-Za-z0-9+/]+(==)?`, without trimming anything. In Java and Kotlin, use `matches` and not `$`, which also allows a line break at the end.
2. With `PrivDMv2` instead of the dot, without `==`, and filled up with `=` to a multiple of 4 characters, it is strictly valid base64.
3. The bytes have exactly the format of their type. Everything is counted from after the type, and "key number" means a u32 from 1 to 65535:

| Type | Bytes after the type |
| --- | --- |
| Text | At least 47, starts with a key number |
| INIT | 1261: `0`, key number, … |
| REPLY | 1297: `0` or `1`, key number, … |
| CONFIRM | 177: `0` or `1`, key number, … |
| REQUEST | 9, and the first one is 1 to 4 |
| PAIR | 40, then a whole INIT, REPLY, CONFIRM, REQUEST or DEVICES with its own magic and type, which has the format of this table too |
| GROUP_KEY | Key number, 40, number of members from 1 to 20, 8 for each, 4, number of copies, 64 for each |
| GROUP_SHARE | 8, length of the head, a whole GROUP_KEY with its magic and type that ends before the number of copies, number of copies, 64 for each |
| GROUP_HISTORY | 45 + 50 for each of 1 to 28 keys |
| JOIN | 8, number of tags up to 19, 8 for each, a whole INIT with its magic and type |
| ROLES (`0x27`) | 1241. Only newer versions read it, and all others hide and ignore it |
| DEVICES | 29 + 60 for each of 0 to 23 entries |

4. It ends with `==` if it is a REQUEST, GROUP_HISTORY, ROLES or DEVICES. Without that it is a normal text, like `.Ewwwwwwwwwwwww` or a dot with 40 M.
5. If it is another type, it doesn't end with `==`, and has at least one digit from `0` to `9`. So nothing that only has letters is ever a message, whatever its length is.

Turn short messages into the long form right when they are read, and compare only that. The same message can be in the chat in both forms, and is the same one in everything that compares texts: own messages that were posted, pending ones, edits, and what is sent again. Only the UI shows what is really in the chat.

The dot isn't markdown, a mention, a command or a character of base64, and doesn't fit any pattern of version 1. `vectors.json` has both forms of each type in `short`, and texts that are no messages in `notShort`. QR codes, and messages inside of phrases and other messages, don't have a short form.

SecureChats up to 1.1.1-beta6 and Aliucord up to 1.2.2 only know the long form. They show short messages as text that isn't encrypted, skip the keys in them, and go on with their last key, which the others can still read. They may also keep writing with a key that somebody who was removed has. After the update, a device has to read everything since 2027-01-02 again once (the TypeScript version notes that in `readsShort` of each chat). Then it finds the keys that it skipped, who was removed, and all texts.

### Invisible text

So that the chat isn't full of base64, a text (type `0x01`) can be hidden inside of a phrase that the sender chose, like "Encrypted message" (the default) or an emoji. People without the plugin only see the phrase. The bytes of the message are the same, so for everything else in this document it makes no difference how it was posted. The phrase isn't encrypted or protected. Once the message is decrypted, don't show it.

**Discord can remove invisible characters**, and it doesn't say which. Variation selectors, which version 1.0 used, arrived as nothing but the phrase. So never post a hidden message without comparing it with what Discord made of it, see "Comparing". An app that can't compare or can't edit messages posts the short form, and only reads hidden ones.

**Leave out the 6 magic bytes.** They would be the same invisible characters in every message. What is hidden starts with the type `01` and the key number. The bytes, without base64, are read as one row of bits, highest bit first. It is filled up with zero bits to a multiple of the bits for each symbol. Each group of bits is one symbol:

| Method | Bits | Symbols for 0, 1, 2, … | UTF-16 units each |
| --- | --- | --- | --- |
| `dense` | 3 | `U+200B` `U+200C` `U+200D` `U+2060` `U+2061` `U+2062` `U+2063` `U+2064` | 1 |
| `safe` | 2 | `U+200B` `U+200C` `U+200D` `U+2060` | 1 |
| `tags` | 6 | `U+E0020` + value | 2 |

- The symbols are directly after the first space (`U+0020`) of the phrase: `Encrypted ` + symbols + `message`. Then they are never at the end, where invisible characters are most likely to be cut off.
- A phrase without a space, like a single emoji, is posted as phrase + space + symbols + `U+2800`. That last one looks empty, but isn't a space.
- The result has to have at most 2000 UTF-16 units. With the default phrase, a text of 695 bytes (UTF-8) fits with `dense` and `tags`, and one of 447 bytes with `safe`. Anything longer is posted in the short form.
- Only texts (`0x01`) are hidden. All other types are always posted in the short form, and never found in a phrase without the magic bytes.
- Post the short form or use another method if reading the result doesn't give the same message again.

To read one, try these in this order, and take the first one that works. "Read from" a place means up to the first character that isn't a symbol of this method. It only works if less than one symbol of bits is left over and these are zeros.

1. **With the magic bytes**, which everything up to SecureChats 1.1.1-beta7 and Aliucord 1.2.2 has. Look for their symbols anywhere: first those of `dense` (16 symbols), then `safe` (24), then `tags` (8). Read from the first place of the first method that is found. These bytes are the whole message, with any type. If they can't be read, don't try the other methods, but go on with 2. This has to work forever, but nobody should post it anymore.
2. **Without them.** Read from directly behind the first space (`U+0020`) of the content, with `dense`, then `safe`, then `tags`. It is a message only if all of this is true:
   - There are at least 5 different symbols, or all 4 with `safe`. Messages are random, so they always have them. Other tools often write bits with 2 or 3 invisible characters, and `dense` has all those of `safe` too.
   - The bytes start with `01`, and what comes after that has the format of a text in the table of the [short form](#short-form): at least 47 bytes, and a key number from 1 to 65535.

   Put the 6 magic bytes in front of it, and use only that from then on.
3. **Variation selectors** of version 1.0, see below.

If nothing is found, it is a normal text, and is shown exactly as it is. People and other plugins use invisible characters too: joiners in emojis and in some languages, tags in flags, and whole texts that are hidden in others. Never remove them, and never call such a text encrypted. InvisibleMessages (StegCloak) doesn't use `U+200B`, and every hidden message starts with it if it isn't in tags, so those two can't be mixed up.

What was copied out of a chat can have several. Only the first one counts. Somebody who writes more words in front of a copied one sees a normal text, except if it has the magic bytes.

Version 1.0 and 1.1 can only read this, and nobody should post it anymore: `phrase || one variation selector for each byte`. A byte below 16 is `U+FE00 + byte`, others are `U+E0100 + byte - 16`. Look for the first place with the 6 selectors of the magic bytes. Everything from there to the end has to be selectors. They show a message with the methods above as its phrase, and can read it after an update.

SecureChats up to 1.1.1-beta7 and Aliucord up to 1.2.2 don't find hidden messages without the magic bytes. They show the phrase as a text that isn't encrypted. Keys are never hidden in a phrase, so nothing has to be read again after the update: then the texts are there. What they post themselves can be read by everybody.

"What Discord sees" in the details of a message shows the base64 of exactly what is hidden: without `PrivDMv2` if the magic bytes aren't there, and with it if they are. Everything else uses the long form.

#### Comparing

[`delivery.ts`](protocol/delivery.ts) does all of this, and can be ported function by function.

1. Before a hidden message is sent, its content, its long form, the chat and the last message id are saved. If that fails, the short form is sent.
2. It is compared with everything that Discord says about it: the answer to sending it, MESSAGE_CREATE, MESSAGE_UPDATE, and messages that are loaded again. Discord gives a new message a nonce before it has an id. If there is none, its visible part and time decide which one it is.
3. If the same message can be read from it, it has arrived. A length that never worked before is loaded from the server once more before this counts.
4. If not, the message is edited to its short form at once. Without the magic bytes, a message that Discord cut is usually a normal text for everybody: until the edit arrives, others see the phrase and that it isn't encrypted. About a fourth of the cuts leave something that still looks like a text, and then it is one that can't be opened. So the sender can't wait for something that looks broken, and has to find its message by the id, the nonce, or what is left of it. That is the same message, so everybody can read it. This is tried again until it works or the message is gone, also after a restart. If it is a reply, `allowed_mentions.replied_user` is what it was before, because an edit would change that.
5. The method then counts as broken for messages of that length, and the next one is used. Messages with a fourth of that length or less get another chance. If there is no method left, the short form is sent. Phrases without a space are remembered separately.
6. If Discord refuses a hidden message, it is sent again in the short form.

This is about what this device sends, so nothing of it is ever posted.

#### Phrases

[`phrases.ts`](protocol/phrases.ts) has the rules. The user has a list of up to 50, each with up to 100 UTF-16 units. Every message gets the next one that can be used, or a random one. An edited message and one that is sent again keep theirs. If no phrase can be used, it's "Encrypted message". Invisible characters in a phrase are removed, because they could be read as symbols. A phrase can't be empty, ping somebody, have a link or markdown, look like an encrypted message, or start like a command.

## Keys of a 1:1 chat

Each key has a number (`epoch`, starts at 1) and a key id (8 bytes).

| Secret | Made from | Kept |
| --- | --- | --- |
| `ROOT` | The exchange and the `ROOT` before it | Until the next key |
| `HISTORY` | `KDF(ROOT, "history")` | Forever, to read old messages. `ROOT` can't be calculated from it |

### INIT

Posts a public key. 1268 bytes, 1692 characters.

| Bytes | |
| --- | --- |
| 7 | Magic and type `0x10` |
| u8 | Flags, 0 |
| u32 | Number of the new key |
| 8 | `base`: id of the key that it replaces. Zeros for a fresh start, then the number is 1 |
| 1216 | X-Wing public key |
| 32 | `MAC(KDF(ROOT of base, "rotate"), SCOPE \|\| u64 sender \|\| everything before this)`. Zeros for a fresh start |

`SCOPE` = `u16 2 || u8 1 || u64 channel || u64 lower user id || u64 higher user id`. The 2 is the version.

### REPLY

1304 bytes, 1740 characters.

| Bytes | |
| --- | --- |
| 7 | Magic and type `0x11` |
| u8 | Flags. 1: has a password check |
| u32 | Number of the new key, as in INIT |
| 32 | `HASH("init", INIT)`, of the whole INIT |
| 1120 | X-Wing ciphertext |
| 32 | Password check, or zeros |
| 76 | Device box |
| 32 | `MAC(KDF(ROOT, "confirm responder"), everything before this)` |

Both then have the new key:

```
CORE       = REPLY up to and with the ciphertext, 1164 bytes
TRANSCRIPT = HASH("transcript", SCOPE || u64 initiator || u64 responder || INIT || CORE)
ROOT       = KDF(shared secret, "root", TRANSCRIPT, 32, salt = ROOT of base, or zeros for a fresh start)
KEY ID     = first 8 bytes of TRANSCRIPT
```

The new `ROOT` needs the old `ROOT` **and** the new shared secret, so a rotation is never just a new key that is locked with the old one.

### CONFIRM

184 bytes, 248 characters.

| Bytes | |
| --- | --- |
| 7 | Magic and type `0x12` |
| u8 | Flags. 1: has a password check |
| u32 | Number of the new key |
| 32 | `HASH("reply", REPLY)`, of the whole REPLY |
| 32 | Password check, or zeros |
| 76 | Device box |
| 32 | `MAC(KDF(ROOT, "confirm initiator"), everything before this)` |

### Password check

Optional, for plugins that also have passwords. SecureChats on desktop and Android doesn't: it sends zeros without the flag, and ignores the check of others.

Only for a password (version 1) that belongs to this chat or this person. **Never the shared password**: the other side could use the check to find out whether a guess is right.

Its AES key `P` = PBKDF2-HMAC-SHA-256(password, `"vencord-baseconv-v1"`, 100000 rounds, 32 bytes) is used for `MAC(KDF(ROOT, "password responder"), P)`, or `"password initiator"` in CONFIRM. Because of `ROOT`, somebody who only records the chat can't use it to guess the password. Somebody who took part in the exchange can try weak passwords with it.

The result is "matches", "differs" or, if only this side has one, "missing". Warn about the last two. "Password matches" can be shown, but **never as Verified**: the password may have been sent through Discord.

### Device box

Gives the new key to the user's other linked devices: `SEAL(KDF(LINK KEY, "device box", u64 user || u64 channel), ROOT || KEY ID || PREVIOUS, everything before the box)`. Without linked devices these are 76 random bytes, so the other side can't tell. A `LINK KEY` of only zeros is an error.

`PREVIOUS` is the id of the key that the user had before, or zeros if there was none. For a rotation that is `base`. For a fresh start it is the key that the user gave up, which is how the other devices know that the user agreed to that. Whoever opens a box also checks the MAC at the end of the message with the `ROOT` in it.

### Safety code

`KDF(ROOT, "safety code", empty, 60 bytes)`. Each 5 bytes are a number, modulo 100000, with leading zeros: 12 groups of 5 digits. This is about 199 bits, so looking for keys that lead to the same code is hopeless.

The code depends on every exchange so far, and changes with each rotation. Show the key's number next to it ("Key 5"), because the codes only match while both use the same key. A chat that was verified stays verified through rotations.

## Rules of a 1:1 chat

**The order of the chat decides.** Each device handles all hidden messages of a chat once, in the order of their message ids, including its own once they are in the chat. After being offline it loads what it missed first, and only then posts anything. The state is saved **before** something is posted, otherwise a crash can lose a private key that the other side already answered. That way all devices of both people end up with the same key.

A key is used from its CONFIRM on, and **a CONFIRM only counts if its key replaces exactly the one that is in use at that point of the chat**. That also goes for the one who posted it: it switches when it sees its own CONFIRM in the chat. Everything else, like a CONFIRM for an older key, is ignored.

**First exchange.** "Start secure chat" posts a fresh INIT. The other side answers by itself with REPLY, if nobody has a key for this chat yet and the user has written in this DM before or is a friend. Otherwise it asks first, and the chat works like before until then. The INIT's sender posts CONFIRM. The REPLY's sender also switches if it could decrypt a message with the new key. Until then the chat works like before, and the UI shows "Waiting for X". "Start secure chat" isn't offered again while a CONFIRM is waiting to be posted.

**Private key.** Deleted as soon as REPLY is valid, or the INIT isn't needed anymore.

**Rotation.** 7 days after the last key, or after 300 messages (files count too), the next device that sends a message posts an INIT with the current key as `base`. It doesn't if there is a warning, or if somebody started an exchange in the last 24 hours. The current key is used until the new one is confirmed, however long that takes.

**Both at once.** For the same `base`, **the INIT that is later in the chat wins**:
- An own INIT is already in the chat, and another one comes: drop the own one and answer the other one.
- A REPLY that wasn't in the chat yet when a newer INIT came isn't posted anymore. But its key is remembered, because it may have been sent just then, and its CONFIRM still counts.
- The own one isn't in the chat yet: it will be the later one, so ignore the other one. But remember it. If exactly that one is posted again (because it was deleted), or its sender asks for the REPLY, it is answered after all.

Discord's order is the same for everybody, so both decide the same. A rule like "lowest user id wins" needs both INITs to arrive: if one of them is deleted or hidden, or a linked device is offline, both can wait for each other forever.

**An INIT was handled already** (by its hash): ignore it, except for the last one that couldn't be answered. This stops replays. A fresh INIT from before the current key never counts either.

**A CONFIRM can't be taken back.** Once REPLY is valid, CONFIRM is posted and counts, whatever the user presses after that. The other side may have it already. Nothing else from the same device is posted before it.

**Key changed.** These lead to a warning:

| Warning | When | If the user accepts |
| --- | --- | --- |
| `new`: "X's key changed" | A fresh INIT while there is a key | It is answered |
| `old`: "X uses an old key, maybe from a backup" | An INIT with a `base` from the history. If `base` is the key right before the current one, it may just have been late, or its sender misses the CONFIRM: post that again when they ask for the REPLY, and only warn when they ask a second time. The same goes for a `base` that isn't known at all, unless a linked device has a newer key: after a backup was restored, both sides can have replaced the same key with different ones | A fresh INIT is posted |
| `device`: "Another device of yours has another key" | See "Linked devices" | That key is used |
| `confirmed`: "X uses the key that you took back" | A CONFIRM for a REPLY after the user chose to keep the old key | That key is used |
| `unlinked`: "A device of yours that isn't linked started a secure chat" | An own first CONFIRM whose box can't be opened | A fresh INIT is posted |

- Nothing can be sent, **not with the old key, a password or unencrypted**, until the user decides and, after accepting, until the new key is confirmed. Received messages can still be read.
- After accepting, the chat isn't verified anymore. Only what the user was asked about can be accepted. If another INIT comes in the meantime they're asked again, and if they accept that one too, **only the last one counts**. A CONFIRM for an earlier REPLY leads to the `confirmed` warning. That also goes for REPLYs from before the current key.
- While there is a `device`, `confirmed`, `answer` or `previous` warning (the last two are only for groups), a new INIT doesn't replace it, because somebody already uses that other key. The user is asked about the INIT after that.
- Keep the old key: what the warning was about is ignored, and the old key is used again. If somebody already uses the other key, it is kept for reading, with the label for old keys. This is also possible while waiting for the new one. REPLYs that are already posted are remembered, for the `confirmed` warning.
- A rotation that finishes in the meantime doesn't take back the warning, and doesn't stop the start from the beginning.
- Starting from the beginning while there is a key works like accepting: nothing can be sent until the new key is confirmed.

**Linked devices.** They follow rotations by themselves, with the device boxes. For a fresh start, one device needs to know that the user accepted it on the other one, and didn't take it back:
- Without a key here, a confirmed box is used.
- The CONFIRM is from an own device, and the box has the current key as `PREVIOUS`: use the new key. That device can't take it back anymore.
- The CONFIRM is from the other person, for a REPLY of an own device: `device` warning, unless the user accepted the same INIT here.
- The device that did it posts DEVICES as soon as it uses the new key, also after accepting a `device` or `confirmed` warning. That takes the warning away by itself, usually within seconds.
- A confirmed box with an unknown `base` means that something is missing. Ask with REQUEST 4.

**No way back to version 1.** After any device of the user had a key in a chat, nothing is sent there with a password or unencrypted by itself, also if this device doesn't have the key. Turning encryption off is a deliberate choice of the user. Received version 1 messages can be read, but have a "Password only" label.

**Labels.** What matters for trust (an old key, a wrong time, a shared key, a copy) gets the label "Encrypted · See details", and the details of the message say what it is. The labels have to differ from a normal "Encrypted" one.

**Old keys.** A message that was sent **or edited** more than 10 minutes after its key was replaced is shown with such a label, because somebody who stole that key could have written it. For a key that the user gave up after a warning, this goes for everything after that.

**Never unencrypted by accident.** These matter as much as the encryption itself:
- If the keys aren't loaded yet or can't be read, nothing is sent in DMs and groups.
- Load what was missed before sending. If that fails, don't send, and try again later. Until it worked, the position in the chat must not move past what wasn't loaded, because a key change could be in there.
- Posting a hidden message again after an error is up to the plugin: try it again with longer and longer pauses, and after each connection. Stop after 3 times if it was posted but never shows up in the chat.
- **Before the first message in a group without a known key**, a device looks for a secure chat in the last 1000 messages (10 requests), also if none of the newest ones is encrypted. Otherwise one that was installed again would send unencrypted after 100 such messages of others. It does that once for each group, remembers the newest message from then, and after a restart only looks at what came after that. Opening the group is enough to start it. If there are more than 1000 unencrypted messages after the last encrypted one, it doesn't find it.
- Once a chat gets its first key, turn encryption on there, also if it was off before. Tell the user if somebody else encrypted a group.
- A text with an unknown key id shows that somebody uses encryption here, for example an own device that this one isn't linked with. Load what was missed first, because the exchange may just not be loaded yet. If the key is still unknown, this chat counts as one that had a key from then on. Anybody can write such a text, so the user has to be able to turn encryption off there. The same goes for a group after a valid GROUP_KEY, also without a copy.
- Discord may send a failed message again as it was. It goes through all checks like a new one, and is encrypted again if the key isn't the current one anymore.
- Only one process may use the saved state. If there are several windows, the others have to stop first.

**Something is missing.**

| What | What happens |
| --- | --- |
| An INIT or REPLY was deleted before it was answered | Its sender posts exactly the same bytes again, at most 3 times |
| The other side was active after INIT, but there is no REPLY | REQUEST 1 |
| The other side was active after REPLY, but there is no CONFIRM | REQUEST 2 |
| A message has an unknown key id | Load older messages first, then REQUEST 3 (group) or 4 (own device). Otherwise show "This device doesn't have this key" |
| The private key or all keys are lost | "Start secure chat" again. The other side sees "X's key changed" |

**Limits**, so that nobody can make a device post or save without end: 5 posted REPLYs until a key is confirmed or a day has passed, 3 repeats of the same message, 8 open REPLYs. Hashes that are remembered: 500 INITs, 50 own messages, 50 REPLYs of the other side.

### REQUEST

| Bytes | |
| --- | --- |
| 7 | Magic and type `0x13` |
| u8 | 1: REPLY, 2: CONFIRM, 3: group key, 4: key for an own device |
| 8 | Start of `HASH("init", INIT)`, start of `HASH("reply", REPLY)`, or key id |

At most one per minute and three per missing thing. Who gets an answer:
- 1 and 2: only the other person of the chat. They get the same bytes as before. If their INIT lost against a newer one that they didn't see, they get that one. If it couldn't be answered before, it is now.
- 3: only somebody who was let in **with that key**. They count as somebody without a copy again, see "Copies". It may be posted long after the key, and the answer may come long after that.
- 4: only the user's own account. Linked devices that have or had this key answer with DEVICES, which only they can open. In a group only those that can send with it do, and they also post a GROUP_SHARE, which has the list of who was let in. It can be without copies.

## Texts

| Bytes | |
| --- | --- |
| 7 | Magic and type `0x01` |
| u32 | Key number |
| 8 | Key id |
| 28 + n | `SEAL(KDF(HISTORY, "message", u64 sender), PLAIN, AAD)` |

- `PLAIN` = `u8 0 || u48 time || text as UTF-8`. Ignore the first byte when reading.
- `AAD` = `the 19 bytes before || u64 channel || u64 sender || u64 edited message`. The last one is 0 for a new message, and the message's id for an edit. Receivers try 0 first, then the message's id.
- The key is found by its id. The number is for people and for the order.
- The sender and channel are those that Discord shows, so a message that is moved to another person or chat can't be decrypted.
- If the time is more than 10 minutes away from that of the message (or its edit), show when it was really written. This makes repeated old messages visible. The same nonce in a second message is marked as a copy.
- At most 1446 bytes of UTF-8 fit. Longer texts aren't sent, with a hint to split them.

## Files

The extension is `.vcenc`, the name is random. Version 1 plugins show that they can't open it.

| Bytes | |
| --- | --- |
| 8 | `"VCENC" 02 00 00` |
| u32 | Key number |
| 8 | Key id |
| 28 + n | `SEAL(KDF(HISTORY, "file", u64 sender), PLAIN, the 20 bytes before \|\| u64 channel \|\| u64 sender)` |

`PLAIN` = `u48 time || u16 length of META || META || file`. `META` is JSON as in version 1: `filename`, `mimeType`, and for voice messages `waveform` and `durationSecs`.

- Others can write anything into `META`. Check the types, and only show images (not SVG), videos and audio. Everything else is `application/octet-stream`.
- Files get the same labels as texts, for an old key and for a time that is more than 10 minutes off.

Version 1 (`"VCENC" 01 00 00`) stays as it was.

## Groups

Only group DMs, with up to 20 people including the user. Servers can only use passwords, with EncryptDMs.

A group key is 32 random bytes. Its creator locks a copy for each person that was let in, with a key that only the two of them have. Nobody needs a secure 1:1 chat for that: the exchange can also happen in the group.

Nobody has to have a menu open, and nobody has to be online at the same time as somebody else. The only things that need a tap are "Encrypt this group" and "Let in". Everything else happens as soon as each device is online.

### Pairs

Two members of a group that have a **secure 1:1 chat with a key use that one**, and nothing else: if that chat has a warning, there is no key for the two. Otherwise a warning could be avoided in a group. The one exception is a partner who lost that key, see "Letting in". All others can be a pair in this group. A pair follows all rules of a 1:1 chat, with its own state, and with these differences:

- `channel` is the group. So `SCOPE`, and with it every key, belongs to this group and these two people.
- Its hidden messages are posted in the group, in a PAIR message.
- The safety code is that of the pair.
- What is bound to `u64 user || u64 channel` for own devices (device box, DEVICES) is bound to `u64 user || u64 channel || u64 partner`, otherwise the keys of one pair could be passed off as those of another.
- There are no texts or files with the key of a pair. Each copy of a group key counts as a message.
- The first INIT of a pair always has a proof (below). One without is ignored, because JOIN is there for that.
- The key that is used to lock copies can also come from an exchange that only the other side still has to finish: an own fresh REPLY that wasn't declined, or an own CONFIRM that isn't in the chat yet. Only the owner of the private key can open what is locked with it, and that is all that a CONFIRM would show too. A copy from the partner that can be opened with it counts as the CONFIRM.
- While the user has accepted a new INIT, only the REPLY to that one counts.
- **Warning `previous`:** the user let the partner in with a new key, but the partner goes on with the one from before. Maybe somebody else let them in first, or the JOIN wasn't theirs. It is only shown if the partner locks a copy of a GROUP_KEY with the older key, and only if that GROUP_KEY is new and counts, or is a GROUP_SHARE of the newest one. So a repeated message and a JOIN never cause it. Until the user decides, neither of the two keys counts, both are kept, and a new group key is needed. The UI asks if it was the partner who asked to join again:
  - Yes: the newer key counts. The older one is given up.
  - No: the older key counts again. The newer one is declined.
- If a linked device posts a GROUP_KEY with a copy for the partner that is locked with a REPLY of the partner that this device didn't accept, there is a `device` warning.

### PAIR

| Bytes | |
| --- | --- |
| 7 | Magic and type `0x22` |
| u64 | The partner of the sender. Not the sender |
| 32 | Proof, or zeros |
| n | A whole INIT, REPLY, CONFIRM, REQUEST 1, 2 or 4, or DEVICES, with its magic and type |

`proof = MAC(KDF(HISTORY of the group key, "pair proof", u64 sender || u64 partner), key id of the group key || message)`. It shows that somebody who can read the group wrote this, so Discord alone can't put itself between two members that were introduced by a third one.

- Only a fresh INIT and the REPLY to it can have one. **A fresh INIT without one, or with a wrong one, is ignored.**
- A REPLY has one exactly if its INIT had one. Otherwise it has to answer an own JOIN. **A REPLY without a proof to an INIT that had one is ignored.**
- The group key can be the current one or one before it, **as long as nobody was taken off the list or went out since then** (see "Who is in"). Remember up to 10 of those. Somebody who was removed could make the proof otherwise. **While anybody on the newest list is out, there are no proofs**, and a key whose list has somebody who is out is never used for one, also not later.
- The sender of a REPLY makes its proof with the same group key as that of the INIT. If that isn't allowed anymore by then, it isn't posted, and a new INIT follows at the next chance. Whoever receives it accepts a proof with any group key that is allowed for them at that point.
- An INIT whose proof can't be checked because the device has no copy of the newest group key yet is kept, and handled once there is one.

A proof doesn't say who of the group wrote it, so it never leads to "Verified".

### GROUP_KEY

| Bytes | | |
| --- | --- | --- |
| 7 | Magic and type `0x23` | `HEAD` |
| u32 | Key number | `HEAD` |
| 8 | Id of the key that it replaces, zeros for the first one | `HEAD` |
| 32 | `KDF(group key, "group commitment")` | `HEAD` |
| u8 | Number of members | `HEAD` |
| 8 each | All members including the creator, sorted from low to high, each once | `HEAD` |
| u32 | Who was let in: bit n is member number n, from 0. The creator always is | `HEAD` |
| u8 | Number of copies | |
| 64 each | `u64 member \|\| id of the 1:1 or pair key [8] \|\| locked key [48]` | |

```
GROUP HASH = HASH("group", u16 2 || u8 3 || u64 channel || u64 creator || HEAD)
KEY ID     = first 8 bytes of GROUP HASH
HISTORY    = KDF(group key, "history", GROUP HASH)
locked key = AES-256-GCM(KDF(HISTORY of the 1:1 or pair key, "group key", GROUP HASH || u64 from || u64 to), nonce = 12 zero bytes, group key), ciphertext and tag
```

Whoever opens a copy checks that the group key fits the commitment in `HEAD`, so everybody knows that they got the same key. The zero nonce is safe, because every one of these keys is for exactly one plaintext. Texts and files then work like in 1:1 chats, with this `HISTORY`.

Type `0x20` (and its shares, `0x21`) is from SecureChats 1.0 and 1.1 and has no list of who was let in. Keep the keys from before to read, but ignore new messages of these types: otherwise they would be a way around the list.

### GROUP_SHARE

For people that were let in, but that the creator has no key with. Anybody who was let in and has the key can post it.

| Bytes | |
| --- | --- |
| 7 | Magic and type `0x24` |
| u64 | Creator |
| u8 | Length of `HEAD` |
| n | `HEAD` of the GROUP_KEY, with its type `0x23` |
| u8 | Number of copies |
| 64 each | As above, `from` is the one who shares |

### GROUP_HISTORY

Older keys for somebody who was let in, if the user chose that.

`magic [6] || 0x25 || u64 recipient || key id of the 1:1 or pair key [8] || SEAL(KDF(HISTORY of that key, "group history", u64 channel || u64 sender || u64 recipient), u8 number || (u32 key number || key id [8] || u48 until || HISTORY [32])..., the 23 bytes before)`, with up to 28 keys.

- Only taken from somebody who is let in with the current key, and only if it was locked with the current key of the two. It doesn't have to be the one who let the user in, because two people can do that at once. **These keys are only for reading.** They never replace a key that is already there, and are never used to send or for a proof. Keep at most 200 of them.
- It has the newest 28 keys that were replaced, which is about half a year.
- Messages with them are labeled "Shared by X", because X could have made them up together with the key.
- Two members can share different keys with the same key id, and one of them is wrong then. Keep both, and use the one that a message can be decrypted with. The real key from a GROUP_KEY replaces them.

### JOIN

A wish to be let in. It has a fresh INIT that **any** member can answer, so whoever lets the user in can lock the group key for them right away.

| Bytes | |
| --- | --- |
| 7 | Magic and type `0x26` |
| 8 | Id of the newest group key that the user knows. Receivers ignore it. It is only for the sender, who asks again if there is a newer one that they can't open |
| u8 | Number of tags, at most 19 |
| 8 each | Tags |
| 1268 | A fresh INIT |

There is one tag for each member that the sender still has a 1:1 or pair key with, in any order:

`tag = first 8 bytes of MAC(KDF(HISTORY of that key, "join", u64 channel || u64 sender || u64 member), HASH("init", INIT))`

It shows that member that this is the same device as before, so it doesn't look like a changed key. A tag fits if it is from the key that the member locks group keys with for them, or from one that directly replaces it and still has to be confirmed. **Keys that were replaced or given up don't count.** Without one that fits it is a new device, or somebody else. Each answer is a normal REPLY in a PAIR, without a proof. `SCOPE` and the transcript have the one who answers, so each of them gets a different key from the same INIT.

**It proves nothing else.** Like the first INIT of a 1:1 chat it is trusted once the user taps, and only comparing codes shows that Discord didn't change it.

### Who is in

These terms are used below:

- **The newest key** is the last GROUP_KEY in the chat that counts (see "Which key counts"). A device knows its list **even if it can't open it**.
- **The list** is that of the newest key. It decides about everything that somebody sends, and not the one of the last key that the device could open.
- **The current key** is the last one that this device could open and use. If it isn't the newest one, the device doesn't send with it.

**Who is out** follows from the chat alone, so every device that reads the same messages knows the same, also if it is new, was offline or can't open the keys. It is kept for the chat that the device follows, and in the same way for each of the others (see "Joining"). Go through the messages in their order, and keep for each person who is out a set of key ids. At the first key nobody is out.

- **A GROUP_KEY that counts:** everybody who was on the list or is out, and isn't on the new list, is out, and the id of this key is added to their set. Somebody who is out and is on the new list:
  - is in again if the key **directly replaces one from their set**. Its maker knew that they were out, so it was a new decision.
  - is in again if the key that it replaces never was in the chat for this device. That one was deleted, and the maker knew more.
  - otherwise stays out, and nothing is added to their set. Its maker didn't know yet.
- **A system message that somebody was removed, left or was added:** that person is out. Their set is empty if they are on the list, and has the id of the newest key otherwise. So if they are on the list, they can only be in again after a key without them. What they asked for, and what the user decided about them, is gone too.

These are messages of Discord itself: type 1 (`RECIPIENT_ADD`) and type 2 (`RECIPIENT_REMOVE`), and the person is in `mentions`. Members can't send, edit or delete them. **Only the type counts, never the text**, and a text in them is ignored. Both types are needed, because Discord lets people leave without a message, but not come back without one. Somebody on the list who isn't in the Discord group is out as well, from the next key on.

- **Nothing counts of what somebody sends who is out**, they get no copies, and the next key that anybody makes is without them.
- A GROUP_KEY that doesn't count changes nothing about who is out.
- "Never was in the chat" means that the id isn't one of those that are remembered: the last 500 of this chat, or 50 of another one (see "Which key counts").
- Sets have the last 50 ids, and there are up to 200 people. If there are more, those who aren't in the Discord group go first, because anybody on the list could make them up.
- A device that couldn't read the chat from its start takes the first list that it finds as it is.
- A device that has an older current key doesn't trust those who were on its list and were out since then. They can't give it a copy, and it doesn't let them in with an own key, until it could open a newer one.

**A new key right away:** as soon as somebody who has the newest key is out or isn't in the Discord group anymore, the others make one without them, without waiting for the next message. They take turns like with copies: member number n of the list, without everybody who is out or isn't in the Discord group, waits n × 3 seconds (+ 1), linked devices up to 2.5 seconds longer, and checks that nobody else did it.

### Joining

- **Start:** the first key is made by whoever taps "Encrypt this group". Everybody they have a 1:1 key with is let in right away. If somebody else's first key was faster, the device asks to join instead.
- **Finding the chat:** a device that sees a group for the first time loads messages from the newest one backwards, until there are no more or it has 1000. It follows the chat in there by itself only if all of this is true:
  - It got to the first message of the group. **If it had to stop because of the limit, the user always chooses**, because somebody could have written that much to hide the real one.
  - The first GROUP_KEY that it found has zeros as the one that it replaces, so this is the start.
  - The GROUP_KEY of each text is there too, and comes before it.
  - Every GROUP_KEY that replaces another one, but doesn't count, is from somebody who is on the newest list, or from somebody who is out and only goes on with a key that is there.
  - Somebody is in there who isn't out.

  Otherwise **it follows none and doesn't ask by itself.** The UI shows which chats there are, and who is in each of them according to whom, and the user picks one. If there is only one, that is one button.
- **Other chats:** a GROUP_KEY from somebody who isn't on the list never changes anything. The UI shows it as another secure chat in this group, at most one for each maker. Somebody who is out can start one too, with zeros as the key that it replaces, but not go on with the one that they are out of. Chats of people who are in this one aren't shown. Only the user can go there, with a tap that is about exactly the key that was shown. If it isn't there anymore, nothing happens. Then this device gives up the chat that it was in, and keeps its keys for reading.
- **Which chat is the right one:** if a GROUP_KEY doesn't count, and replaces a key that isn't zeros and that this device never saw (not in the remembered ids of its chat or of any other one), the chat that the device follows may have become this one. So that other chat is marked as undecided. It doesn't matter who made the key, if that person is out here, or who is on its list.
  - **While there is an undecided chat and the user is on the list of the own one, nothing is sent, no key is made, nobody is let in, and there is a warning** (state `choose`). If the user isn't on the list yet, this starts as soon as they are let in.
  - The UI shows the chat that the user is in, with everybody on its list whatever else they asked for, and all undecided ones. There are two answers. **Stay:** the chats that were shown aren't undecided anymore. **Switch:** like for any other chat, see above, and none of the others is undecided anymore.
  - **Remember the makers of the chats that the user decided against**, up to 200. Their keys never make a chat undecided again, so everybody can cause this question only once. That is needed because somebody who was never let in can cause it too, with a made-up key.
  - Only an answer ends it, or a key that counts, if its maker is on the list of the undecided chat and it replaces one of that chat: then both are the same now. So whoever was out there at some point, or wasn't on one of its lists, was out since the current key, and isn't trusted before this device could open a newer one (see "Who is in"). That is checked before the key itself is used. Otherwise Discord could show a made-up key that ends the question and lets in again who was removed there, and that person could go on with a real one. Another key of the same maker, a JOIN from them, or the deleted message being there again doesn't. If the maker starts another chat, that one is undecided instead.
  - If the user starts a new chat, all others are decided too.
  - Each linked device asks for itself.
- **Asking:** a device that follows a chat where the user isn't on the list posts JOIN by itself, and saves the private key. It does that once more if the user was let in with a copy that it can't open. It never does if it has a current key, or if the user turned encryption off in this group. At most 3 in a row. **Somebody who was removed, and a device that lost its keys, only ask if the user taps "Ask to be let in".** A JOIN that was deleted is posted again.
- **Wishes:** only the newest JOIN of each person counts. One that was handled before is ignored, and so is one with an invalid public key. It is gone when the person is let in by anybody, leaves, finishes an exchange, or writes with the current key. If they are in already and one of the tags fits, they only need a copy, except if there is another wish in their name: then this one takes its place. There is one notification per person until the user answers.
- **Letting in:** the UI of everybody who was let in shows who asked. Nothing happens without the user's tap, and the tap is about one person. It is only for the JOIN that the UI showed, so if another one came in the meantime, the user has to look again. The UI asks whether they may also read older messages, and **the default is no**.
  1. If there was no fitting tag, a REPLY to the JOIN is posted, also if an exchange with them waits for something. If the two had a key before, the UI says first that it changed, also if that key was given up (the state is called `asks-again`). From then on the key of the pair counts here, and not that old key of the 1:1 chat (see "Replaced key").
     If a tag fits that old key of the 1:1 chat, after somebody else was let in as them, there is no REPLY, and the 1:1 chat counts again.
  2. If they are on the newest list, a new group key without them. Otherwise the others couldn't see that this is a new decision.
  3. Right after that, a new group key with their bit and a copy for them. So they can't read what was written before.
  4. If the user chose to share older messages, GROUP_HISTORY once that key is in the chat.

  The person opens all of that when they are online the next time, and their CONFIRM follows. Encryption is on for them from then on, also if they had turned it off before.
- **REPLY to a JOIN:** anybody can write one, so **it is only an offer**. Keep up to 3 of each member. Its key may only open a GROUP_KEY or GROUP_SHARE **of that same member**, and nothing is ever locked with it. If that group key becomes the current one, the key of the two is real, and only then a CONFIRM is posted. All other answers are thrown away, and the private keys too. Everybody else is met with an INIT with a proof.
  - If this device has a 1:1 key with the sender, the REPLY is ignored.
  - If it has a key with them for this group, or one that only needs the CONFIRM, the new one leads to the `answer` warning. So a second REPLY never replaces a key silently. If the user accepts it, the CONFIRM is posted.
- **The private keys of JOINs** are deleted as soon as the user is in, and after 30 days at the latest, also if the app was closed in between. After that the device doesn't ask again by itself.
- **Who can let in:** everybody on the list. A device without a current key only takes a key from somebody who is on the list.
- **Replaced key:** if the user let in somebody who lost the key of the 1:1 chat, remember which key that was. If the 1:1 chat gets another one:
  - From a fresh exchange that the user accepted there: the 1:1 chat counts again in this group. Then a new group key is needed, because whoever had the key of the pair may not have the new one.
  - From a rotation: whoever has the old key goes on with it, maybe on a stolen device. So nothing is decided silently. There is the `previous` warning for the pair, with the new key of the 1:1 chat as the older one of the two. Remember that one as the replaced key from now on. "Yes" keeps the pair, and "no" makes the 1:1 chat count again. If the pair has a warning already, wait until that is decided. If the pair has no key, the 1:1 chat counts again without a question.
- **Ignoring** is only on this device, and only hides the person. Others can still let them in.
- **Removing** makes a new group key without their bit. They keep what they could read before, and the UI says so.
- Letting in and removing are saved until a key with that change is the current one and the next key builds on it. If the next key has another key as the one that it replaces, its creator didn't know about the change, so it is made again. If it does build on the change, they decided something else, and that counts. **Letting in is never made again** if the newer key replaces one that this device hasn't seen: somebody may have removed the person there. That also counts for keys that it can't open.
- **Lost:** if a device can't open the newest key and has no key with anybody on the list who could give it a copy, it doesn't make one either. A REPLY to a JOIN that wasn't confirmed isn't enough for that, because maybe nobody has its key. The UI says so and offers to ask again. It also offers that after an hour without a copy.
- **Starting a new chat** is only offered to somebody who isn't on the list of any chat that is shown, because otherwise the others think that the user can read this one, and would never see the new one. Asking is offered instead. The one exception: if the user asked and nobody let them in for a day, maybe nobody has the key anymore. Then everybody can start again, and sees the others' wishes there. The same is refused if it is tried without the UI.

### Copies

A GROUP_KEY shows who was let in without a copy for them. **Everybody who has the key and a key with such a person gives them one** with GROUP_SHARE, without being asked. Member number n of the list waits n × 3 seconds (+ 1) and checks that nobody else did it. At most 3 times per key and person. REQUEST 3 follows if there is none after 30 seconds, if the message was deleted, or right away if the copy can't be opened.

- Somebody whose key with the person comes from a REPLY to a JOIN that wasn't confirmed waits until all others had their turn: the person may have been let in by somebody else, and then never uses that answer. So does somebody who already gave them a copy of this key, because they couldn't use it.
- Copies are only taken from people on the list who were already on that of the current key, if there is one.
- **A GROUP_SHARE whose GROUP_KEY isn't in the chat:**
  - If the device follows a chat, it only counts if it has the key that the device waits for, because a linked device named it or somebody wrote with it. The copy has to fulfil the rules for a key that is used (see "Which key counts"). Then its list counts as that of the newest key, and who is out changes like with a GROUP_KEY, once. Every other one is ignored.
  - If the device follows none, it is shown as another chat that the user can choose, except if it is an older key of one that is shown already. It never makes a chat undecided.
- **Nobody gets a copy that is locked with a key that an unlinked device has.** The UI says that they have to be online once, so that there can be a new one.

### Which key counts

- **The newest GROUP_KEY in the chat counts**, also for those who have no copy of it. The same rule as in 1:1 chats, so two at once are no problem. It has to fulfil all of this:
  - **Its sender is on the list at this point**, and isn't out. It doesn't matter if they are in the group at the moment.
  - It doesn't have zeros as the one that it replaces, except if it is the first one. Two people can start at the same time, and then the first one counts.
  - Its number is at most 1000 higher than that of the newest key. So nobody can use up the numbers.
  - It was never edited.
  - It wasn't handled before, also not if it was ignored then. Remember the last 500 key ids that counted, and 50 for each other chat. Only keys of people on the list are remembered there, otherwise others could push out the real ones.
  - It isn't one that this device already replaced. That is checked with the saved keys too, so an old key can't come back when those 500 are full. It is the same for keys from linked devices.
- **A key that counts is used only if** its copy was locked with the key of the two that was current when it was opened, there was no warning, and its sender is also on the list of the current key and wasn't out since then. Somebody with an old key could have made it otherwise. With one that was current when the message was written, the group key can only be used to read. With one that was replaced before that, or that the user didn't accept, it isn't opened at all.
- **Own GROUP_KEYs that this device didn't make:** the copies in there prove nothing, because everybody who has a key with the user could have made it, and Discord could show it as the user's own. It is only used if a linked device sends the key itself with the `LINK KEY` (DEVICES, entry of kind 3). That message follows every GROUP_KEY right away if there are linked devices. Without any, it is never used.

### Rules

- **Before every message**, the sender compares the member list of the current key with who is in the group now. If they differ, it makes a new key first, if nobody did yet. Whoever left is no member and not let in anymore, also if they come back. Somebody new is a member, but isn't let in.
- A device without a copy of the newest key **doesn't send**, not even with the one before. It waits up to 60 seconds for a copy. If nobody is online, it makes a new key itself, for those who are in both lists: the last one that it could open, and the newest one. If the newest list only takes people out, it doesn't have to wait. If it let in people that this device doesn't know, the new key has the last key that this device could open as the one that it replaces. So the device of whoever let them in notices, and does it again.
- **Starting again:** if there was a secure chat already, the first key of the new one is only for its maker, and everybody else has to be let in. Having a key with somebody isn't enough, because they could be out of the chat before. For the others it is another chat (see "Joining").
- **Nobody is let in by somebody else's device by itself.** When a device makes a key because of time, messages or members, it takes the list of the current key, without those who left.
- **A GROUP_KEY or GROUP_SHARE is invalid if it has a copy for somebody who isn't let in with it**, for its sender, or two for the same person. Otherwise somebody outside could make a key with a copy for themselves, and Discord could show it as the user's own.
- If somebody who is let in writes with a key that has a higher number and was never in the chat, its message was deleted. Then the device waits for a copy too.
- The number is that of the newest key + 1, from 1 to 2^31. It is only for people, and for the limit above.
- After the user accepted a new key of a member, or decided about a `previous` or `device` warning, make a new group key. Also when one of those two appears, because whoever had the other key can read until then.
- Everybody can open the key from the chat later, so it is used right away. No CONFIRM is needed.
- After 7 days or 300 messages, whoever writes next makes a new key first and sends their message with it. If two do that at once, the tie rule decides.
- 1:1 and pair keys that are due are rotated whenever a group key was locked with them, also if nobody writes in those chats. Otherwise an old stolen key would open new group keys.
- While a 1:1 chat or pair has a warning, its partner gets no copy, and copies from them aren't used.
- **Codes and "Verified" are about one key.** The UI only shows them for a member if the code belongs to exactly the key that group keys are locked with for that member, and not while a new group key is needed because of a changed one.
- If the user closed the 1:1 chat with a member, Discord doesn't list it anymore. Remember whose it was. Otherwise its key and its warnings wouldn't count in groups.
- **Introducing:** whoever writes and has no key with somebody who was let in posts an INIT with a proof for that pair, for at most 3 people at once, and again after a day without an answer. Until it is done, others give them copies. So not everybody has to let in everybody. Nobody does this if the 1:1 chat with that person has a warning.
- A group where somebody posted a group key counts as secure for everybody who saw that, also if they aren't let in: nothing is sent unencrypted there unless the user turns encryption off.
- The UI lists all members and says who can read, who wants to join, and who doesn't use the plugin yet. It only says what the device knows:
  - "Can read this chat": on the list of the newest key, which this device has.
  - "Let in, but not connected with you yet": the same, but there is no key with them, or it was declined.
  - "Should be able to read this chat": on a newer list that this device can't open.
  - While the user has to choose a chat, only who uses the plugin. Who is on which list is shown with the chats.

**Groups of SecureChats 1.0 and 1.1:** the old keys stay for reading. The first message makes a key of the new type, with zeros as the one it replaces, and lets in everybody who had a copy of the last old key and is still in the group. Only these people can make it. A key from anybody else is another chat. Who of them is out follows from the system messages like above. Those from before the update count too: read the 8 days before the last message that was handled again, once. Whoever left earlier than that and came back is still in.

## Own devices

Devices of one user share a random `LINK KEY` of 32 bytes.

### TRANSFER

Everything that a device needs. Used by QR codes and backups.

| Bytes | |
| --- | --- |
| u8 | 2 if it has keys of pairs, entries of kind 3 or the flag 2. Otherwise 1 |
| 32 | `LINK KEY`, zeros in a backup |
| u64 | User |
| u48 | Time |
| u16 | Number of chats |
| each | `u64 channel \|\| u64 partner, 0 for the keys of a group \|\| u16 number of entries \|\| ENTRY...` |
| u16 | Number of passwords of version 1. SecureChats writes 0 and ignores them |
| each | `u8 kind \|\| u64 id \|\| u16 length \|\| password as UTF-8`. Kinds: 0 shared (id 0), 1 user, 2 chat |

`ENTRY`, 60 bytes: `u8 kind || u8 flags (1: verified, 2: shared by another member, see GROUP_HISTORY) || u32 key number || key id [8] || PREVIOUS [8] || u48 until || secret [32]`. Kind 1 is the current key of a 1:1 chat with its `ROOT`. Kind 2 is a key that is only for reading, with its `HISTORY`. Kind 3 is the group key itself of the current key of a group. It comes after the same key as kind 2. It must not be in backups: leave it out when writing one. `PREVIOUS` is the key that it replaced, or zeros. `until` is when it was replaced, or 0 for the current one. Entries are in the order that the keys were used in.

If a channel has an entry with partner 0, the others with the same channel are the pairs of that group.

### QR codes

The desktop shows them, the phone scans them. The transfer is cut into parts of 700 bytes, and each code has the base64 text of:

`magic [6] || 0x40 || first 8 bytes of SHA-256(transfer) || u16 index from 0 || u16 number of codes || part`

If there is more than one, they are shown one after the other in a loop, and can be scanned in any order. The phone checks the hash, that there is a `LINK KEY`, that the user is the one who is logged in, and that the time is at most 10 minutes off. **It also asks "Are these codes on your own computer?"** before it uses them: somebody else could show codes with their own `LINK KEY`, and would then get every new key.

**The codes have private keys in them.** Warn before they are shown, hide them after 2 minutes, and never save or log them.

Both devices then use the desktop's `LINK KEY`. The phone takes the entries with the rules for DEVICES below, and gives all keys that only it had to the desktop with DEVICES, in their chats. The time of the codes is used where a message's time would be. If both had a current key for the same chat, both show the `device` warning, and the user picks one on either of them. The phone only handles hidden messages that are newer than the transfer. In a group it also reads the 8 days before that, without PAIR messages, to know who was let in and who wants to join.

The phone starts reading a chat where the transfer ends. Use the earliest of the transfer's time, the phone's time and the last message of the chat, because one of the clocks can be wrong. A CONFIRM from before the devices were linked has a box that can't be opened. It doesn't lead to the `unlinked` warning if its last MAC fits the current key.

If there are very many keys, the codes only have the newest ones of each chat (about 400 in total), so that they can be scanned in time. A backup always has all of them.

### DEVICES

`magic [6] || 0x30 || SEAL(KDF(LINK KEY, "devices", u64 user || u64 channel), u8 number || ENTRY..., the 7 bytes before)`, with up to 23 entries of this chat, the newest last. For a pair the context also has `u64 partner` at the end, and the message is inside of a PAIR. Posted after linking, after a fresh start, after each own GROUP_KEY, to answer REQUEST 4, and when a chat was verified on one device. A `LINK KEY` of only zeros is an error here too.

- Entries only lead **forward**: the current key changes only if the `PREVIOUS` of the newest entry leads back to the current key, over as many entries as needed. Another newest key leads to the `device` warning. Keys from the history never come back. So Discord can't bring back an old key by repeating an old message.
- If the way there goes over a key that the user declined here, that is a `device` warning too.
- If a key on the way has the number 1, the user started from the beginning on the other device, and that replaces a start or warning here. Only a `new` warning about an INIT that the other device didn't answer stays. Without a number 1, all warnings and starts here go on.
- If the newest entry is the current key here, a `device` warning about one of the older entries is gone: the user decided on the other device.
- If the user accepted on both devices at once, each has the other's key. Both notice that (the current key is an older entry, and the newest entry is a key that was given up here), and warn again.
- Without a key here, the newest one is used.
- The group key of kind 3 can only be used once the device also has its `HEAD`, from the GROUP_KEY or a GROUP_SHARE, and it fits the commitment. It has to be the newest key, or the device doesn't follow any chat yet. One that was replaced here already is ignored, because Discord can repeat an old message.
- Older keys are always added for reading. Any DEVICES message or chat in a TRANSFER means that there was a key, also with no entries, so there is no way back to version 1.

### Unlinking

The remaining devices get a new `LINK KEY` by linking them again. The unlinked device still has all current keys, so then **all 1:1 keys are rotated, and after that all group keys**. Until a rotation is confirmed, that chat isn't safe from the unlinked device, and the UI lists those.

### Backup

`"VCBAK" 01 00 00 || u32 rounds || salt [32] || SEAL(key, TRANSFER, the 44 bytes before)`

The key is PBKDF2-HMAC-SHA-256(password as UTF-8, salt, rounds, 32 bytes), with 1000000 rounds. Accept 600000 to 10000000. The password has at least 12 characters, and the UI offers to make one. PBKDF2 and not Argon2, because every platform has a fast, established version of it.

A backup has no `LINK KEY`, so that a stolen old backup can't be used to read newer keys. Its entries are taken with the rules for DEVICES, but **a current key from a backup isn't verified, and nothing is sent with it**. It is only used to start a rotation right away, also if there was an exchange in the last 24 hours: the device reads what came after the backup, so that one may have ended long ago with another key. If it is still the current one of the other side, the chat works again after that. Otherwise they get a warning. If keys were rotated after it was made, the other side sees "X's key changed" at the next exchange.

## Libraries

| Platform | X-Wing | Everything else |
| --- | --- | --- |
| Desktop, Android (Valenced) | `@noble/post-quantum` | `@noble/hashes`, `@noble/ciphers`. Files and PBKDF2 with the system's |
| Aliucord | Bouncy Castle | `javax.crypto` |
| iOS | CryptoKit (iOS 26) or a library with ML-KEM-768 | CryptoKit, CommonCrypto for PBKDF2 |

## Porting

A port is done when it reads and writes the same bytes as the other platforms, and follows the same rules. This order works well:

1. **X-Wing.** Check the library against [`xwingVectors.json`](protocol/xwingVectors.json): key from seed, encapsulation with fixed randomness, decapsulation.
2. **Basics.** `LABEL`, `HASH`, `KDF`, `SEAL`, base64, the short form (`short` and `notShort`), invisible text in [`vectors.json`](protocol/vectors.json): `hidden`, the old `hiddenWithMagic` and `hiddenInSelectors`, `hiddenCases` with what has to be read from several, cut and unusual ones, and `notHidden`, which has to stay as it is. Everything after this depends on them.
3. **Reading.** Open each text, file, handshake, group key, DEVICES message, transfer and backup in [`vectors.json`](protocol/vectors.json). It has all secrets and results in between, so a difference can be found step by step. This alone is enough to read messages.
4. **Writing.** What the port makes can be checked by reading it again, and by sending it to somebody with the desktop plugin.
5. **The rules of 1:1 chats.** Port [`dm.ts`](protocol/dm.ts) function by function. It has no network or UI code: messages go in, and the new state and what to post come out. Writing it again from the text above isn't a good idea, because the difficult cases are in the order of events.
6. **Groups and linked devices.** Port [`group.ts`](protocol/group.ts) the same way. It uses `dm.ts` for pairs. Linked devices can come later. A port without them fills device boxes with random bytes.

[`engine.ts`](protocol/engine.ts) connects all of this to a chat app: the order of messages, catching up after being offline, saving, posting and asking for missing keys. It only needs the few functions of `Platform`, so it shows what an app has to offer. [`engine.test.ts`](protocol/engine.test.ts) and [`group.test.ts`](protocol/group.test.ts) run it against a [simulated Discord](protocol/simulation.ts). [`raw.ts`](protocol/raw.ts) is what it needs from a message of Discord, also system messages and edits. [`attack.test.ts`](protocol/attack.test.ts) has what outsiders, removed members and a Discord that lies can try in a group, [`roster.test.ts`](protocol/roster.test.ts) is about who is in and out, and [`randomGroups.test.ts`](protocol/randomGroups.test.ts) does that in random order. They share [`attacker.ts`](protocol/attacker.ts). Port these three if you write the rules for groups yourself.

[`short.ts`](protocol/short.ts) and [`short.test.ts`](protocol/short.test.ts) are about the short form, and what people write that looks like it.

Reading invisible text is enough for a first version. To also send it, port [`carrier.ts`](protocol/carrier.ts), [`phrases.ts`](protocol/phrases.ts) and [`delivery.ts`](protocol/delivery.ts), and then [`delivery.test.ts`](protocol/delivery.test.ts), which has a Discord that changes invisible characters in every way we could think of.

Worth porting too: [`protocol.test.ts`](protocol/protocol.test.ts) for the formats, and [`chat.test.ts`](protocol/chat.test.ts), which simulates chats with devices that are offline, deleted messages and attacks. Its random runs found most of the mistakes in this code.

Easy to get wrong:

- Ids are unsigned 64-bit numbers. Don't put them into a `Double`, and not into a JSON number.
- Salts and contexts that are empty or zeros still have to be given to HKDF as written above.
- The hash of an INIT or REPLY is about the whole message as bytes, not its text.
- Compare MACs in constant time, and check lengths before reading.
- `dm.ts` also needs its own messages, once they are in the chat. That is when a new key starts to count.
- Save the state before posting.
- Never log keys, and keep them out of anything that syncs or is backed up without encryption.
