/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { getPhrase, reveal } from "../../../src/plugins/secureChats/protocol/carrier";
import { describeDetails, Opened } from "../../../src/plugins/secureChats/protocol/details";
import { isEncryptedText, MAX_TEXT_BYTES } from "../../../src/plugins/secureChats/protocol/messages";
import { defaultPhrases, PhraseSettings } from "../../../src/plugins/secureChats/protocol/phrases";
import { shorten } from "../../../src/plugins/secureChats/protocol/short";
import { splitFirst } from "../../../src/plugins/secureChats/protocol/split";
import { DECRYPTING, describeProblem, DETAILS, ENCRYPTED_LABEL, getLabel, PLAIN, UNREAD, UNUSUAL_LABEL } from "../../../src/plugins/secureChats/protocol/texts";
import { addCommand, ENCRYPTED, onModule, showToast, withChanges } from "../../shared/discord";
import { hasSealedFiles, startMedia } from "../../shared/encryptedMedia";
import { DrawnMessage, refuse, startMessages } from "../../shared/encryptedMessages";
import { Part, Prepared, shared } from "../../shared/encryptionPlugins";
import { addTrayButton } from "../../shared/tray";
import { attempt } from "../../shared/unsent";
import { openDetails } from "./Details";
import { Devices } from "./Devices";
import { callNative } from "./native";
import { PhrasesEntry } from "./Phrases";
import { openSecureChat } from "./SecureChat";
import { canHaveSecureFiles, decryptChatFile, encryptChatFile, encryptForChat, FileKey, getDelivery, getDisplayName, getEngine, getProblem as getKeyProblem, hasLoadFailed, isSecureChat, isUnexpectedlyPlain, mayBeSecure, prepareSend, readMessage, startSecureChats, useAttention, waitForKeys } from "./secureChats";

interface Settings {
    previewEverySite: boolean;
    /** Secure chats that the user turned encryption off in, by channel id */
    disabledChats: Record<string, boolean>;
    phrases?: PhraseSettings;
    /** Messages that may have to be repaired, as JSON and by user id */
    sent?: Record<string, string>;
}

const defaultSettings: Settings = { previewEverySite: false, disabledChats: {} };

const UNSUPPORTED = "Not sent: SecureChats doesn't work with this version of Discord. Turn off encryption to send";
const KEY_PROBLEMS = {
    blocked: "Not sent: this chat waits for a new key, or for you to decide about one",
    "not-let-in": "Not sent: somebody in this group has to let you in first",
    "no-copy": "Not sent: your phone doesn't have the newest key yet. It is asking the others, so try again in a minute"
};
const MUST_ASK = "Not sent: this phone can't read this chat. Ask to be let in";
const NO_KEY = "Not sent: this chat doesn't have a key";
const TOO_LONG = "Not sent: this is too long to encrypt. Split it into shorter messages";
const NO_SETTINGS = "Not sent: the settings of SecureChats can't be read. Install it again to fix that";
const NO_KEYS = "Not sent: the keys of this chat couldn't be loaded. Try again in a moment";
const UNKNOWN_CHAT = "Not sent: SecureChats couldn't check whether this chat is encrypted. Check your connection and try again";
const FAILED_FILE = "Not sent: a file couldn't be encrypted. It may be too big";

/** The user waits for this, so it is shorter than what Discord's requests can take */
const SEND_LIMIT_MS = 15_000;

const getByteLength = (text: string) => encodeURIComponent(text).replace(/%../g, "x").length;

export default plugin<Settings>({
    jsonStorage: { load: true, default: defaultSettings },

    start({ cleanup, jsonStorage }) {
        /** What is shown next to messages. The label of a file says nothing about the text next to it */
        const textLabels = new Map<string, string>();
        /** What is known about files, by their id */
        const openedFiles = new Map<string, Opened>();
        /** What messages are hidden in, because Discord only has the decrypted text then */
        const phrases = new Map<string, string>();

        const getSettings = () => jsonStorage.cache ?? defaultSettings;
        // Valenced ignores a broken file
        const loadSettings = () => Promise.resolve(jsonStorage.cache ?? jsonStorage.get()).catch(error => { console.error("SecureChats", error); })
            .then(() => jsonStorage.cache ? undefined : refuse(NO_SETTINGS));
        const isOff = (channelId: string) => getSettings().disabledChats[channelId] ?? false;
        const setOff = (channelId: string, value: boolean) => { jsonStorage.set({ disabledChats: { [channelId]: value } }); };

        const openChat = (channelId: string) => openSecureChat({
            channelId,
            storage: jsonStorage,
            useIsOff() {
                jsonStorage.use();
                return isOff(channelId);
            },
            setOff: value => setOff(channelId, value)
        });

        const refuseWith = (channelId: string, problem: keyof typeof KEY_PROBLEMS): never => {
            const view = problem === "no-copy" ? getEngine()?.getGroupView(channelId) : undefined;
            const mustAsk = view?.canAsk && !view.hasAsked;
            const text = mustAsk ? MUST_ASK : KEY_PROBLEMS[view?.hasAsked ? "not-let-in" : problem];
            // First, so that the user sees it even if the menu can't be opened
            showToast(text);
            try {
                if (problem !== "no-copy" || mustAsk || view?.hasAsked) openChat(channelId);
            } catch (error) {
                console.error("SecureChats", error);
            }
            throw new Error(text);
        };

        /** Resolves with nothing if this isn't a secure chat */
        const getSendKey = (channelId: string, isSealed = false, mustEncrypt = false) => {
            let timer: ReturnType<typeof setTimeout>;
            const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("The keys took too long")), SEND_LIMIT_MS); });
            const prepared = (isSealed ? waitForKeys() : Promise.resolve()).then(() => prepareSend(channelId));
            return Promise.race([prepared, limit]).catch(error => {
                console.error("SecureChats", error);
                return refuse(getEngine() && !isSecureChat(channelId) ? UNKNOWN_CHAT : NO_KEYS);
            }).then(key => {
                clearTimeout(timer);
                // The engine could have stopped in the meantime
                if (!key) return mustEncrypt || isSecureChat(channelId) ? refuse(NO_KEY) : undefined;
                if (!messages.canEncrypt()) refuse(UNSUPPORTED);
                return typeof key === "string" ? refuseWith(channelId, key) : key;
            });
        };

        const check = (channelId: string) => {
            if (!mayBeSecure(channelId) || jsonStorage.cache && isOff(channelId)) return;
            if (jsonStorage.cache && messages.canEncrypt() && !getKeyProblem(channelId)) return;
            return loadSettings().then(() => {
                if (isOff(channelId)) return;
                // Known without waiting for Discord
                const problem = getKeyProblem(channelId);
                if (problem === "no-copy") prepareSend(channelId).catch(error => console.error("SecureChats", error));
                if (problem) refuseWith(channelId, problem);
                // Messages only wait in the chat if that version of Discord can show and encrypt them
                if (!messages.canEncrypt()) return getSendKey(channelId);
            });
        };

        /** Groups where the user knows that somebody has another secure chat */
        const splitNotices = new Set<string>();
        const isEncrypting = (channelId: string) => isSecureChat(channelId) && !isOff(channelId);
        const showSplit = (channelId: string) => {
            if (splitNotices.has(channelId) || !getEngine()!.getAttention(channelId).isSplit) return;
            splitNotices.add(channelId);
            showToast(UNREAD);
        };

        const media = startMedia<FileKey>({
            cleanup,
            callNative,
            isEverySiteAllowed: () => getSettings().previewEverySite,
            canOpen: ({ channel_id }) => canHaveSecureFiles(channel_id),
            open: (message, file, once) => decryptChatFile(message, file, once).then(opened => {
                if (opened) openedFiles.set(file.id, opened.details);
                return opened && opened.file;
            }),
            encrypt: encryptChatFile
        });

        /** The last step before it is sent. Edited messages and failed ones that are sent again keep their phrase */
        const hideText = (channelId: string, content: string, encrypted: string, editedId?: string) => {
            const text = reveal(encrypted);
            const phrase = editedId ? phrases.get(editedId) : getPhrase(content);
            return getDelivery()?.hide({ channelId, text, editedId, phrase }) ?? Promise.resolve(shorten(text));
        };

        /** Resolves with nothing if this isn't a secure chat. This doesn't use async functions, because Hermes can lose what they return or throw */
        const prepare = (channelId: string, content: string, uploads: object[], editedId?: string, part?: Part): Promise<Prepared | undefined> => {
            // Discord sends failed messages again as they are
            const isSealed = isEncryptedText(content);
            // Edits of encrypted messages and the rest of a long one stay encrypted, also if encryption is off now
            const mustEncrypt = isSealed || messages.wasEncrypted(channelId, editedId) || part === "encrypted";

            return loadSettings().then(() => {
                if (isOff(channelId) && !mustEncrypt) return;
                return getSendKey(channelId, isSealed, mustEncrypt).then(key => {
                    if (!key) return;
                    const engine = getEngine()!;
                    const sealed = isSealed ? engine.reopen(channelId, content, editedId) : undefined;
                    const text = sealed?.text ?? shared.openPasswordText?.(channelId, content) ?? content;
                    if (!part && getByteLength(text) > MAX_TEXT_BYTES) refuse(TOO_LONG);
                    const split = part ? splitFirst(text, MAX_TEXT_BYTES) : { part: text };
                    const encrypted = !text || sealed?.keyId === key.keyId ? content : encryptForChat(channelId, split.part, key, editedId);
                    if (!editedId) showSplit(channelId);
                    // Files are sent with the last part
                    const files = split.rest === undefined ? uploads : [];
                    return (files.length
                        ? media.encryptUploads(files.map(upload => shared.passwordUploads.get(upload) ?? upload), engine.startFile(channelId, key)).catch(error => {
                            console.error("SecureChats", error);
                            return refuse(FAILED_FILE);
                        })
                        : Promise.resolve(files)
                    ).then(encryptedUploads => hideText(channelId, content, encrypted, editedId).then(hidden => ({ content: hidden, uploads: encryptedUploads, rest: split.rest })));
                });
            });
        };

        const messages = startMessages({
            id: "secure-chats",
            cleanup,
            media,
            isEncrypted: isEncryptedText,
            decrypt(message) {
                const result = readMessage(message);
                if (result?.kind !== "text") return;
                textLabels.set(message.id, getLabel(result));
                const phrase = getPhrase(message.content);
                if (phrase) phrases.set(message.id, phrase);
                else phrases.delete(message.id);
                return result.text;
            },
            getProblem(message) {
                const result = readMessage(message);
                // Until the keys are loaded, or if there are many messages to decrypt
                if (!result) return hasLoadFailed() ? undefined : DECRYPTING;
                return result.kind === "text" ? DECRYPTING : result.kind === "missing" ? describeProblem(result) : undefined;
            },
            getLabel(message, { isReadable, isTextDecrypted, hasDecryptedFiles }) {
                const { id, channel_id, content, attachments } = message;
                if (!isTextDecrypted && isEncryptedText(content)) {
                    const result = readMessage(message);
                    // Then there is something else in place of the text, see getProblem
                    if (!result) return hasLoadFailed() ? "not decrypted" : undefined;
                    return result.kind === "text" || result.kind === "missing" ? undefined : describeProblem(result);
                }
                const fileLabels = attachments.flatMap(file => openedFiles.get(file.id) ?? []).map(getLabel);
                const labels = [isTextDecrypted && textLabels.get(id), ...hasDecryptedFiles ? fileLabels : []].filter(Boolean);
                if (!labels.length && (isTextDecrypted || hasDecryptedFiles)) labels.push(ENCRYPTED_LABEL);
                // EncryptDMs has its own label for messages with a password
                if (!ENCRYPTED.test(content) && !shared.passwordMessages.has(id)) {
                    const hasPlainPart = content ? !isTextDecrypted : attachments.some(({ url }) => url.startsWith("https:"));
                    if (!isReadable && isSecureChat(channel_id)) labels.push("not decrypted");
                    if (hasPlainPart && (content || isReadable) && isUnexpectedlyPlain(message)) labels.push(PLAIN);
                }
                // The text and the files can differ, and only what is unusual has more to say
                const isUnusual = labels.includes(UNUSUAL_LABEL);
                return Array.from(new Set(labels)).filter(label => !isUnusual || label !== ENCRYPTED_LABEL).join(", ");
            },
            isEncrypting: channelId => jsonStorage.cache !== undefined && isEncrypting(channelId),
            mayEncrypt: channelId => jsonStorage.cache !== undefined && !isOff(channelId) && mayBeSecure(channelId)
                && (isSecureChat(channelId) || !getEngine()?.isUpToDate(channelId)),
            isOff,
            check,
            open: (channelId, content) => isEncryptedText(content) ? getEngine()?.reopen(channelId, content)?.text : undefined,
            prepare: (channelId, content, uploads, editedId, part) => prepare(channelId, content, uploads, editedId, part).then(prepared => prepared ?? { content, uploads })
        });

        const showDetails = (given: DrawnMessage) => {
            const { content, files } = messages.getSealed(given);
            const message = withChanges(given.sealedMessage ?? given, { content: content ?? "" });
            const { id, channel_id, author, attachments } = message;
            const engine = getEngine()!;
            const { ChannelStore, UserStore } = valenced.discord.flux.Stores;
            const channel = ChannelStore.getChannel(channel_id);
            const dm = engine.getRecord(channel_id)?.dm;
            const result = readMessage(message);
            const getState = (i: number) => {
                const file = { ...message, attachments: [attachments[i]] };
                return openedFiles.has(files[i].id) || media.hasDecryptedFiles(file) ? "opened" : hasSealedFiles(file) ? "sealed" : "plain";
            };
            openDetails(describeDetails({
                content,
                result,
                hasPassword: !result && (content === undefined || shared.passwordMessages.has(id) || ENCRYPTED.test(content)),
                files: files.map(({ filename, size }, i) => ({ name: filename, size, state: getState(i) })),
                openedFiles: files.flatMap(file => openedFiles.get(file.id) ?? []),
                sender: {
                    name: getDisplayName(author.id),
                    isSelf: author.id === UserStore.getCurrentUser().id,
                    isVerified: channel?.isDM() ? dm?.isVerified ?? false : engine.getGroupView(channel_id).members.some(member => member.id === author.id && member.state === "verified")
                },
                currentKeyId: dm?.session?.keyId,
                partner: channel?.isDM() ? getDisplayName(channel.recipients[0]) : undefined,
                getName: getDisplayName
            }));
        };

        /** Returns nothing for messages without details */
        const addDetails = (sheet: any, message: DrawnMessage | undefined) => {
            const rows = sheet?.props?.children;
            // Calls, pins and the like are also messages
            if (!rows?.props || !message || ![0, 19].includes(message.type) || message.state === "SENDING" || !isSecureChat(message.channel_id)) return;

            const { cloneElement } = valenced.react.React;
            const { ActionSheetRow } = valenced.discord.design.Design;
            const { TableRowAssetIcon } = valenced.components;
            return cloneElement(sheet, {}, cloneElement(rows, {}, rows.props.children,
                <ActionSheetRow.Group hasIcons>
                    <ActionSheetRow
                        label={DETAILS}
                        icon={<TableRowAssetIcon name="ShieldIcon" />}
                        onPress={() => showDetails(message)}
                    />
                </ActionSheetRow.Group>
            ));
        };

        shared.secureChats = { isSecure: isEncrypting, prepare };

        cleanup(
            () => { shared.secureChats = undefined; },
            onModule("modules/messages/native/long_press/LongPressMessageActionSheet.tsx", exports => {
                cleanup(valenced.patcher.instead(exports, "default", (args, original) => {
                    const sheet = original(...args);
                    // Without this entry the menu still has to open
                    return attempt(() => addDetails(sheet, args[0].message)) ?? sheet;
                }));
            }),
            addTrayButton("secure-chats", {
                label: "Secure chat",
                icon: "ShieldIcon",
                useBadge(channelId) {
                    jsonStorage.use();
                    return useAttention(channelId);
                },
                onPress: openChat
            }),
            addCommand("-5003", {
                name: "secure",
                description: "Start a secure chat here without a password, let people in, compare codes, or answer a warning",
                execute(_, channelId) { openChat(channelId); }
            }),
            // After the functions for sending, so nothing is sent unencrypted if this fails
            startSecureChats({
                // Messages can be read without the settings, but then nothing is sent
                ready: () => Promise.resolve(jsonStorage.cache ?? jsonStorage.get()).catch(() => { }),
                isOff: channelId => !jsonStorage.cache || isOff(channelId),
                // The settings may still be loading
                onSecured: channelId => { loadSettings().then(() => { if (isOff(channelId)) setOff(channelId, false); }); },
                onChange: messages.retry,
                getPhrases: () => getSettings().phrases ?? defaultPhrases,
                loadSent: userId => getSettings().sent?.[userId],
                saveSent: (userId, text) => jsonStorage.set({ sent: { [userId]: text } })
            })
        );
    },

    SettingsComponent({ api: { jsonStorage } }) {
        const { Page } = valenced.components;
        const { TableRowGroup, TableSwitchRow } = valenced.discord.design.Design;
        const { previewEverySite } = jsonStorage.use() ?? defaultSettings;

        return (
            <Page>
                <PhrasesEntry storage={jsonStorage} />
                <Devices />
                <TableRowGroup>
                    <TableSwitchRow
                        label="Link previews from every site"
                        subLabel="Your phone loads previews in encrypted chats itself, so the site sees your IP address. When this is off, only well-known sites have them"
                        value={previewEverySite}
                        onValueChange={(value: boolean) => jsonStorage.set({ previewEverySite: value })}
                    />
                </TableRowGroup>
            </Page>
        );
    }
});
