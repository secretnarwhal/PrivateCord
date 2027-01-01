/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { fromBase64, toBase64 } from "../../../src/plugins/encryptDMs/protocol/bytes";
import { addQrCode, finishBackup, openBackup, QrProgress, readBackupHeader, readQrTransfer, startBackup, Transfer } from "../../../src/plugins/encryptDMs/protocol/devices";
import { showToast } from "../../shared/discord";
import { openAlert } from "../../shared/sheets";
import { callNative, callNativeSync, onNativeCall } from "./native";
import { getEngine, random, useEngine } from "./secureChats";

interface Props {
    getPasswords(): Transfer["passwords"];
    addPasswords(passwords: Transfer["passwords"]): void;
}

const CAMERA = "android.permission.CAMERA";
const MIN_PASSWORD_LENGTH = 12;
const SCAN_TEXT = "Open EncryptDMs on your computer, press “Link phone” and point the camera at the codes";

const AlertText = ({ children }: { children: React.ReactNode; }) => {
    const { Text } = valenced.discord.design.Design;
    return <Text variant="text-md/medium" color="text-default">{children}</Text>;
};

const report = (text: string) => (error: unknown) => {
    console.error("EncryptDMs", error);
    showToast(text);
};

// Linking

function confirmLink(transfer: Transfer, { addPasswords }: Props) {
    const count = transfer.chats.length;
    openAlert("Are these codes on your own computer?", (
        <AlertText>
            Your phone then uses the same keys, {count === 1 ? "for 1 chat" : `for ${count} chats`}. If somebody else sent you these codes, they could read your secure chats.
        </AlertText>
    ), "Yes, link it", false, () => {
        getEngine()!.importTransfer(transfer).then(() => {
            addPasswords(transfer.passwords);
            showToast("Your phone and computer are linked");
        }).catch(report("The phone couldn't be linked"));
    });
}

function scan(props: Props) {
    let progress: QrProgress | undefined;
    let isDone = false;

    onNativeCall("scanned", text => {
        if (isDone) return;
        try {
            const result = addQrCode(progress, text);
            ({ progress } = result);
            callNativeSync("update-scanner", `${Object.keys(progress.parts).length} of ${progress.total} codes`);
            if (!result.transfer) return;
            isDone = true;
            callNativeSync("close-scanner");
            confirmLink(readQrTransfer(result.transfer, getEngine()!.userId, Date.now()), props);
        } catch (error) {
            if (isDone) showToast(error instanceof Error ? error.message : "These codes don't work");
            else callNativeSync("update-scanner", "This isn't a code of EncryptDMs");
        }
    });
    onNativeCall("scan-closed", error => { if (error) showToast(error); });

    valenced.react.ReactNative.PermissionsAndroid.request(CAMERA).then(result => {
        if (result === "granted") callNativeSync("open-scanner", SCAN_TEXT);
        else showToast("The camera is needed to scan the codes");
    }).catch(report("The camera couldn't be opened"));
}

// Backups

function openPasswordAlert(title: string, text: string, confirmText: string, onConfirm: (password: string) => void) {
    const { TextInput } = valenced.discord.design.Design;
    const { View } = valenced.react.ReactNative;
    let password = "";
    openAlert(title, (
        <View style={{ gap: 12 }}>
            <AlertText>{text}</AlertText>
            <TextInput autoCapitalize="none" autoComplete="off" autoCorrect={false} label="Password" secureTextEntry autoFocus onChange={(value: string) => { password = value; }} />
        </View>
    ), confirmText, false, () => onConfirm(password));
}

const deriveKey = (password: string, backup: Uint8Array): Promise<Uint8Array> => {
    const { salt, iterations } = readBackupHeader(backup);
    return callNative("backup-key", password, toBase64(salt), iterations).then(fromBase64);
};

const openSave = ({ getPasswords }: Props) => openPasswordAlert(
    "Save a backup",
    `The file has all your keys and can read all your secure chats, so it needs a strong password with at least ${MIN_PASSWORD_LENGTH} characters. Without it nobody can open the file, also not you.`,
    "Save",
    password => {
        if (password.length < MIN_PASSWORD_LENGTH) return showToast(`Not saved: use at least ${MIN_PASSWORD_LENGTH} characters`);
        const head = startBackup(random);
        showToast("Saving…");
        deriveKey(password, head).then(key => {
            const backup = finishBackup(head, key, getEngine()!.getTransfer(getPasswords()), random);
            return callNative("save-bytes", toBase64(backup), `encryptdms-${new Date().toISOString().slice(0, 10)}.vcbak`);
        }).then(() => showToast("Saved to your downloads"), report("The backup couldn't be saved"));
    }
);

function restore({ addPasswords }: Props) {
    onNativeCall("picked", file => {
        if (!file) return;
        if (file === "error") return showToast("This file can't be a backup");
        openPasswordAlert(
            "Restore a backup",
            "Old messages can be read right away. Before you can write in a secure chat, a new key is made with the other person, and they may see a warning.",
            "Restore",
            password => {
                const backup = fromBase64(file);
                showToast("Restoring…");
                // Errors of the header also have to end up in the catch
                Promise.resolve().then(() => deriveKey(password, backup)).then(key => {
                    const transfer = openBackup(backup, key);
                    const engine = getEngine()!;
                    if (transfer.userId !== engine.userId) throw new Error("This backup is from another account");
                    return engine.importTransfer(transfer).then(() => addPasswords(transfer.passwords));
                }).then(() => showToast("Your keys are back"), report("Wrong password, or this file isn't a backup of this account"));
            }
        );
    });
    callNativeSync("pick-backup");
}

const openUnlink = () => openAlert(
    "Unlink all other devices?",
    <AlertText>All your keys are replaced, so other devices can't read new messages. In each chat that happens once the other person is online. Devices that you want to keep have to be linked again.</AlertText>,
    "Unlink",
    true,
    () => { getEngine()!.unlinkDevices().then(() => showToast("Other devices are unlinked"), report("That didn't work")); }
);

export function Devices(props: Props) {
    const { TableRow, TableRowGroup } = valenced.discord.design.Design;
    const engine = useEngine();
    if (!engine) return null;
    return (
        <TableRowGroup title="Your devices">
            <TableRow label="Link with computer" subLabel="Scan codes on your computer to use the same secure chats on both" onPress={() => scan(props)} />
            <TableRow label="Save backup" subLabel="A file with all your keys, in case you lose your devices" onPress={() => openSave(props)} />
            <TableRow label="Restore backup" onPress={() => restore(props)} />
            {engine.hasLinkKey() && <TableRow label="Unlink devices" variant="danger" onPress={openUnlink} />}
        </TableRowGroup>
    );
}
