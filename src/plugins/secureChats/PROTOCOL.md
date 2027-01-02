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
- In a group, members can pretend to be another member if Discord helps them. Discord's own sender check is what prevents that normally.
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

Every message is standard base64 with padding, at most 2000 characters. Decoding has to be strict: encoding the result has to give the same text again. It can also be hidden in another text, see below.

| Bytes | |
| --- | --- |
| 6 | `3e b8 af 0c cb f6`, so the text always starts with `PrivDMv2` |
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
| `0x30` | DEVICES | Hidden |

Everything from `0x10` is hidden, also unknown types, and is always posted as base64. If it comes with an invisible text instead, it still counts, but it is shown: people without the plugin see the text in front of it, so the user has to see it too. An unknown type below that is shown as "Made by a newer version of SecureChats". Extra or missing bytes, unknown flags, a password check that isn't zeros without its flag, and wrong MACs make a message invalid, and **an invalid message changes nothing**. The one exception is a GROUP_KEY whose copies can't be opened, see there.

Anything that doesn't start with `PrivDMv2` is the password format of version 1, or not encrypted. Version 1 plugins see a version 2 message as base64 that they can't decrypt: Android 1.3.0 marks it "not decrypted", desktop shows the base64.

### Invisible text

**Don't post messages like this for now, only read them.** On the real Discord, messages arrived with the cover but without the selectors, so nobody could read them. Post base64.

So that the chat isn't full of base64, a message can be hidden behind a text that the sender chose, like "Encrypted message" (the default) or an emoji. People without the plugin only see that text.

`cover || one variation selector for each byte of the message`

A byte below 16 is `U+FE00 + byte`, others are `U+E0100 + byte - 16`. The cover has 1 to 100 code points and no characters from `U+E0100` to `U+E01EF`.

- The result has to have at most 2000 UTF-16 units. Most bytes need two, so about 950 bytes of text fit. Otherwise the message is posted as base64. Only texts are posted like this.
- To read one, search for the first place with the 6 selectors of the magic bytes. Everything from there to the end has to be selectors, otherwise it is a normal text. The cover can have selectors too, as in many emojis.
- The cover isn't encrypted or protected. Once the message is decrypted, don't show it.
- Hashes and everything else are about the bytes, so it makes no difference for the protocol how a message was posted. Receivers have to accept both.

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
| `old`: "X uses an old key, maybe from a backup" | An INIT with a `base` from the history. If `base` is the key right before the current one, it may just have been late, or its sender misses the CONFIRM: post that again when they ask for the REPLY, and only warn when they ask a second time | A fresh INIT is posted |
| `device`: "Another device of yours has another key" | See "Linked devices" | That key is used |
| `confirmed`: "X uses the key that you took back" | A CONFIRM for a REPLY after the user chose to keep the old key | That key is used |
| `unlinked`: "A device of yours that isn't linked started a secure chat" | An own first CONFIRM whose box can't be opened | A fresh INIT is posted |

- Nothing can be sent, **not with the old key, a password or unencrypted**, until the user decides and, after accepting, until the new key is confirmed. Received messages can still be read.
- After accepting, the chat isn't verified anymore. Only what the user was asked about can be accepted. If another INIT comes in the meantime they're asked again, and if they accept that one too, **only the last one counts**. A CONFIRM for an earlier REPLY leads to the `confirmed` warning. That also goes for REPLYs from before the current key.
- While there is a `device` or `confirmed` warning, a new INIT doesn't replace it, because somebody already uses that other key. The user is asked about the INIT after that.
- Keep the old key: what the warning was about is ignored, and the old key is used again. If somebody already uses the other key, it is kept for reading, with the "Old key" label. This is also possible while waiting for the new one. REPLYs that are already posted are remembered, for the `confirmed` warning.
- A rotation that finishes in the meantime doesn't take back the warning, and doesn't stop the start from the beginning.
- Starting from the beginning while there is a key works like accepting: nothing can be sent until the new key is confirmed.

**Linked devices.** They follow rotations by themselves, with the device boxes. For a fresh start, one device needs to know that the user accepted it on the other one, and didn't take it back:
- Without a key here, a confirmed box is used.
- The CONFIRM is from an own device, and the box has the current key as `PREVIOUS`: use the new key. That device can't take it back anymore.
- The CONFIRM is from the other person, for a REPLY of an own device: `device` warning, unless the user accepted the same INIT here.
- The device that did it posts DEVICES as soon as it uses the new key, also after accepting a `device` or `confirmed` warning. That takes the warning away by itself, usually within seconds.
- A confirmed box with an unknown `base` means that something is missing. Ask with REQUEST 4.

**No way back to version 1.** After any device of the user had a key in a chat, nothing is sent there with a password or unencrypted by itself, also if this device doesn't have the key. Turning encryption off is a deliberate choice of the user. Received version 1 messages can be read, but have a "Password only" label.

**Old keys.** A message that was sent **or edited** more than 10 minutes after its key was replaced is shown with "Old key", because somebody who stole that key could have written it. For a key that the user gave up after a warning, this goes for everything after that.

**Never unencrypted by accident.** These matter as much as the encryption itself:
- If the keys aren't loaded yet or can't be read, nothing is sent in DMs and groups.
- Load what was missed before sending. If that fails, don't send, and try again later. Until it worked, the position in the chat must not move past what wasn't loaded, because a key change could be in there.
- Posting a hidden message again after an error is up to the plugin: try it again with longer and longer pauses, and after each connection. Stop after 3 times if it was posted but never shows up in the chat.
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
| u8 | 1: REPLY, 2: CONFIRM, 3: group key, 4: key for an own device, 5: to be let into a group |
| 8 | Start of `HASH("init", INIT)`, start of `HASH("reply", REPLY)`, or key id |

At most one per minute and three per missing thing. Who gets an answer:
- 1 and 2: only the other person of the chat. They get the same bytes as before. If their INIT lost against a newer one that they didn't see, they get that one. If it couldn't be answered before, it is now.
- 3: only somebody who was let in **with that key** and has a 1:1 or pair key with the one who answers. They get a GROUP_SHARE. To avoid many answers, member number n of the list waits n × 3 seconds and checks that nobody else answered.
- 5: nobody by itself, see "Joining".
- 4: only the user's own account. Linked devices that have or had this key answer with DEVICES, which only they can open.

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
- Files get the same labels as texts: "Old key", and the time if it is more than 10 minutes off.

Version 1 (`"VCENC" 01 00 00`) stays as it was.

## Groups

Only group DMs, with up to 20 people including the user. Servers can only use passwords, with EncryptDMs.

A group key is 32 random bytes. Its creator locks a copy for each person that was let in, with a key that only the two of them have. Nobody needs a secure 1:1 chat for that: the exchange can also happen in the group.

### Pairs

Two members of a group that have a **secure 1:1 chat use its key**, and nothing else: if that chat has a warning or no current key, there is no key for the two. All others can be a pair in this group. A pair follows all rules of a 1:1 chat, with its own state, and with these differences:

- `channel` is the group. So `SCOPE`, and with it every key, belongs to this group and these two people.
- Its hidden messages are posted in the group, in a PAIR message.
- The safety code is that of the pair.
- What is bound to `u64 user || u64 channel` for own devices (device box, DEVICES) is bound to `u64 user || u64 channel || u64 partner`, otherwise the keys of one pair could be passed off as those of another.
- There are no texts or files with the key of a pair. Each copy of a group key counts as a message.
- A first exchange is only answered without asking if the user asked to join, or if it comes with a proof (below). Otherwise the user is asked.

### PAIR

| Bytes | |
| --- | --- |
| 7 | Magic and type `0x22` |
| u64 | The partner of the sender. Not the sender |
| 32 | Proof, or zeros |
| n | A whole INIT, REPLY, CONFIRM, REQUEST 1, 2 or 4, or DEVICES, with its magic and type |

`proof = MAC(KDF(HISTORY of the group key, "pair proof", u64 sender || u64 partner), key id of the group key || message)`, with the newest group key of its sender. It shows that somebody who can read the group wrote this, so Discord alone can't put itself between two members that were introduced by a third one. Only a fresh INIT and the REPLY to it have one. **A proof that is there but wrong makes the message invalid. An INIT with a proof is only answered with a REPLY that has one, and a REPLY without one to an INIT that had one is invalid.** Receivers try the current group key and the one before it.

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

- Only taken from somebody who was let in, and only if the recipient asked to join or was let in by them. **These keys are only for reading.** They never replace a key that is already there, and are never used to send or for a proof.
- Messages with them are labeled "Shared by X", because X could have made them up together with the key.

### Joining

- **Start:** the first key is made by whoever taps "Encrypt this group". Everybody they have a 1:1 key with is let in right away.
- **Asking:** a device that sees a GROUP_KEY it wasn't let in with posts REQUEST 5 with that key id, at most once per key and 3 times in total until it is let in. **It is only a wish and proves nothing.** It isn't posted if the user turned encryption off in this group.
- **Letting in:** the UI of everybody who was let in shows who asked. Nothing happens without the user's tap, and the tap is about one person. The UI asks whether they may also read older messages, and **the default is no**.
  1. Without a 1:1 or pair key with them, a fresh INIT for the pair is posted.
  2. Once there is a key with them, a new group key is made, with their bit set. So they can't read what was written before.
  3. If the user chose to share older messages, GROUP_HISTORY follows once that key is in the chat.
- **Ignoring** is only on this account's device and only hides the person. Others can still let them in.
- **Removing** makes a new group key without their bit. They keep what they could read before, and the UI says so. Nobody can remove the last other person's own access to old messages.
- Letting in and removing are saved until a key with that change is the current one in the chat. If somebody else's newer key has another key as the one that it replaces, they didn't know about the change, so it is made again with a new key. If it does build on the change, they decided something else, and that counts.

### Rules

- **Before every message**, the sender compares the member list of the current key with who is in the group now. If they differ, it makes a new key first. Whoever left is no member and not let in anymore, also if they come back. Somebody new is a member, but isn't let in.
- **The newest GROUP_KEY in the chat is the current one**, also for those who have no copy of it. The same rule as in 1:1 chats, so two at once are no problem. It only counts if its sender is in the group now and **was let in with the key that is the current one at this point**. A device that can't use the current key, because it has no copy or there is none, can't know that. It also follows a key with zeros as the one it replaces, if it has a copy of that.
- **Nobody is let in by somebody else's device by itself.** When a device makes a key because of time, messages or members, it takes the list of the current key, without those who left.
- **A GROUP_KEY or GROUP_SHARE is invalid if it has a copy for somebody who isn't let in with it**, for its sender, or two for the same person. Otherwise somebody outside could make a key with a copy for themselves, and Discord could show it as the user's own.
- A GROUP_KEY that was handled before never counts again, also if it was ignored then, so repeating an old message does nothing. Remember the last 500 key ids.
- A device that was just linked, or has no state of a group for another reason, can't know what is old. It makes a new group key before it sends there.
- The number is the current one + 1, at most 2^31. It is only for people, and never decides anything.
- **A group key is only used to send if its copy was locked with the 1:1 or pair key that was current when it was opened**, and that chat had no warning. After the user accepted a new key of a member, make a new group key. Somebody with an old key could have made it otherwise. With an older one it can only be used to read. If the current key can't be used to send, ask for a share. Only make a new one if the list of who was let in is known.
- Everybody can open the key from the chat later, so it is used right away. No CONFIRM is needed.
- After 7 days or 300 messages, whoever writes next makes a new key first and sends their message with it. If two do that at once, the tie rule decides.
- 1:1 and pair keys that are due are rotated first, also in chats where nobody writes. Otherwise an old stolen key would open new group keys.
- While a 1:1 chat or pair has a warning, its partner gets no copy, and copies from them aren't used.
- **Introducing:** whoever makes a group key and has no key with somebody who was let in posts an INIT with a proof for that pair, for at most 3 people at once. Until it is done, others share the key with them. So not everybody has to let in everybody.
- The UI lists all members: you, encrypted, verified, wants to join, waiting, or no sign of the plugin.

## Own devices

Devices of one user share a random `LINK KEY` of 32 bytes.

### TRANSFER

Everything that a device needs. Used by QR codes and backups.

| Bytes | |
| --- | --- |
| u8 | 1 |
| 32 | `LINK KEY`, zeros in a backup |
| u64 | User |
| u48 | Time |
| u16 | Number of chats |
| each | `u64 channel \|\| u64 partner, 0 for a group \|\| u16 number of entries \|\| ENTRY...` |
| u16 | Number of passwords of version 1. SecureChats writes 0 and ignores them |
| each | `u8 kind \|\| u64 id \|\| u16 length \|\| password as UTF-8`. Kinds: 0 shared (id 0), 1 user, 2 chat |

`ENTRY`, 60 bytes: `u8 kind || u8 flags (1: verified) || u32 key number || key id [8] || PREVIOUS [8] || u48 until || secret [32]`. Kind 1 is the current key of a 1:1 chat with its `ROOT`. Kind 2 is a key that is only for reading, with its `HISTORY`. `PREVIOUS` is the key that it replaced, or zeros. `until` is when it was replaced, or 0 for the current one. Entries are in the order that the keys were used in.

### QR codes

The desktop shows them, the phone scans them. The transfer is cut into parts of 700 bytes, and each code has the base64 text of:

`magic [6] || 0x40 || first 8 bytes of SHA-256(transfer) || u16 index from 0 || u16 number of codes || part`

If there is more than one, they are shown one after the other in a loop, and can be scanned in any order. The phone checks the hash, that there is a `LINK KEY`, that the user is the one who is logged in, and that the time is at most 10 minutes off. **It also asks "Are these codes on your own computer?"** before it uses them: somebody else could show codes with their own `LINK KEY`, and would then get every new key.

**The codes have private keys in them.** Warn before they are shown, hide them after 2 minutes, and never save or log them.

Both devices then use the desktop's `LINK KEY`. The phone takes the entries with the rules for DEVICES below, and gives all keys that only it had to the desktop with DEVICES, in their chats. The time of the codes is used where a message's time would be. If both had a current key for the same chat, both show the `device` warning, and the user picks one on either of them. The phone only handles hidden messages that are newer than the transfer.

The phone starts reading a chat where the transfer ends. Use the earliest of the transfer's time, the phone's time and the last message of the chat, because one of the clocks can be wrong. A CONFIRM from before the devices were linked has a box that can't be opened. It doesn't lead to the `unlinked` warning if its last MAC fits the current key.

If there are very many keys, the codes only have the newest ones of each chat (about 400 in total), so that they can be scanned in time. A backup always has all of them.

### DEVICES

`magic [6] || 0x30 || SEAL(KDF(LINK KEY, "devices", u64 user || u64 channel), u8 number || ENTRY..., the 7 bytes before)`, with up to 23 entries of this chat, the newest last. Posted after linking, after a fresh start, to answer REQUEST 4, and when a chat was verified on one device. A `LINK KEY` of only zeros is an error here too.

- Entries only lead **forward**: the current key changes only if the `PREVIOUS` of the newest entry leads back to the current key, over as many entries as needed. Another newest key leads to the `device` warning. Keys from the history never come back. So Discord can't bring back an old key by repeating an old message.
- If the way there goes over a key that the user declined here, that is a `device` warning too.
- If a key on the way has the number 1, the user started from the beginning on the other device, and that replaces a start or warning here. Only a `new` warning about an INIT that the other device didn't answer stays. Without a number 1, all warnings and starts here go on.
- If the newest entry is the current key here, a `device` warning about one of the older entries is gone: the user decided on the other device.
- If the user accepted on both devices at once, each has the other's key. Both notice that (the current key is an older entry, and the newest entry is a key that was given up here), and warn again.
- Without a key here, the newest one is used.
- Older keys are always added for reading. Any DEVICES message or chat in a TRANSFER means that there was a key, also with no entries, so there is no way back to version 1.

### Unlinking

The remaining devices get a new `LINK KEY` by linking them again. The unlinked device still has all current keys, so then **all 1:1 keys are rotated, and after that all group keys**. Until a rotation is confirmed, that chat isn't safe from the unlinked device, and the UI lists those.

### Backup

`"VCBAK" 01 00 00 || u32 rounds || salt [32] || SEAL(key, TRANSFER, the 44 bytes before)`

The key is PBKDF2-HMAC-SHA-256(password as UTF-8, salt, rounds, 32 bytes), with 1000000 rounds. Accept 600000 to 10000000. The password has at least 12 characters, and the UI offers to make one. PBKDF2 and not Argon2, because every platform has a fast, established version of it.

A backup has no `LINK KEY`, so that a stolen old backup can't be used to read newer keys. Its entries are taken with the rules for DEVICES, but **a current key from a backup isn't verified, and nothing is sent with it**. It is only used to start a rotation right away. If it is still the current one of the other side, the chat works again after that. Otherwise they get a warning. If keys were rotated after it was made, the other side sees "X's key changed" at the next exchange.

## Libraries

| Platform | X-Wing | Everything else |
| --- | --- | --- |
| Desktop, Android (Valenced) | `@noble/post-quantum` | `@noble/hashes`, `@noble/ciphers`. Files and PBKDF2 with the system's |
| Aliucord | Bouncy Castle | `javax.crypto` |
| iOS | CryptoKit (iOS 26) or a library with ML-KEM-768 | CryptoKit, CommonCrypto for PBKDF2 |

## Porting

A port is done when it reads and writes the same bytes as the other platforms, and follows the same rules. This order works well:

1. **X-Wing.** Check the library against [`xwingVectors.json`](protocol/xwingVectors.json): key from seed, encapsulation with fixed randomness, decapsulation.
2. **Basics.** `LABEL`, `HASH`, `KDF`, `SEAL`, base64, invisible text. Everything after this depends on them.
3. **Reading.** Open each text, file, handshake, group key, DEVICES message, transfer and backup in [`vectors.json`](protocol/vectors.json). It has all secrets and results in between, so a difference can be found step by step. This alone is enough to read messages.
4. **Writing.** What the port makes can be checked by reading it again, and by sending it to somebody with the desktop plugin.
5. **The rules of 1:1 chats.** Port [`dm.ts`](protocol/dm.ts) function by function. It has no network or UI code: messages go in, and the new state and what to post come out. Writing it again from the text above isn't a good idea, because the difficult cases are in the order of events.
6. **Groups and linked devices.** Linked devices can come later. A port without them fills device boxes with random bytes.

[`engine.ts`](protocol/engine.ts) connects all of this to a chat app: the order of messages, catching up after being offline, saving, posting and asking for missing keys. It only needs the few functions of `Platform`, so it shows what an app has to offer. [`engine.test.ts`](protocol/engine.test.ts) runs it against a simulated Discord.

Worth porting too: [`protocol.test.ts`](protocol/protocol.test.ts) for the formats, and [`chat.test.ts`](protocol/chat.test.ts), which simulates chats with devices that are offline, deleted messages and attacks. Its random runs found most of the mistakes in this code.

Easy to get wrong:

- Ids are unsigned 64-bit numbers. Don't put them into a `Double`, and not into a JSON number.
- Salts and contexts that are empty or zeros still have to be given to HKDF as written above.
- The hash of an INIT or REPLY is about the whole message as bytes, not its text.
- Compare MACs in constant time, and check lengths before reading.
- `dm.ts` also needs its own messages, once they are in the chat. That is when a new key starts to count.
- Save the state before posting.
- Never log keys, and keep them out of anything that syncs or is backed up without encryption.
