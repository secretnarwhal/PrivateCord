/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isSingle } from "../../../src/plugins/secureChats/protocol/carrier";
import { cleanPhrase, DEFAULT_PHRASE, defaultPhrases, describePhrases, getPhraseProblem, getValidPhrases, MAX_PHRASES, PhraseSettings } from "../../../src/plugins/secureChats/protocol/phrases";
import { PHRASES } from "../../../src/plugins/secureChats/protocol/texts";
import { openLongSheet, showAlert } from "../../shared/sheets";
import { getDelivery, useEngine } from "./secureChats";

/** The plugin's storage. What was saved by an older version doesn't have the phrases */
export interface PhraseStorage {
    cache?: { phrases?: PhraseSettings; };
    use(): { phrases?: PhraseSettings; } | undefined;
    set(changes: { phrases: PhraseSettings; }): Promise<void>;
}

const getPhrases = (storage: PhraseStorage): PhraseSettings => ({ ...defaultPhrases, ...storage.cache?.phrases });

function getProblem(phrase: string, others: string[]) {
    const problem = getPhraseProblem(phrase, others);
    const delivery = getDelivery();
    if (problem || !delivery || !isSingle(cleanPhrase(phrase))) return problem;
    return delivery.isWorking(DEFAULT_PHRASE) && !delivery.isWorking(cleanPhrase(phrase)) ? PHRASES.singleNotWorking : undefined;
}

interface EditorProps {
    storage: PhraseStorage;
    /** The place in the list, or undefined for a new one */
    index?: number;
    onDone(): void;
}

/** In an alert and not in the list, because the keyboard could cover the list */
function PhraseEditor({ storage, index, onDone }: EditorProps) {
    const { AlertActionButton, AlertModal, Text, TextInput } = valenced.discord.design.Design;
    const { React, ReactNative: { View } } = valenced.react;
    const { phrases } = getPhrases(storage);
    const [phrase, setPhrase] = React.useState(index === undefined ? "" : phrases[index] ?? "");
    const others = phrases.filter((_, i) => i !== index);
    const problem = getProblem(phrase, others);
    const save = (changed: string[]) => {
        storage.set({ phrases: { ...getPhrases(storage), phrases: changed } });
        onDone();
    };
    return (
        <AlertModal
            title={index === undefined ? "Add phrase" : "Change phrase"}
            extraContent={
                <View style={{ gap: 8 }}>
                    <TextInput label={PHRASES.placeholder} defaultValue={phrase} autoFocus onChange={setPhrase} status={problem && phrase ? "error" : "default"} />
                    <Text variant="text-sm/medium" color={problem && phrase ? "text-feedback-critical" : "text-muted"}>{phrase && problem || "For example “Gone fishing” or 👋"}</Text>
                </View>
            }
            actions={
                <>
                    <AlertActionButton
                        text="Save"
                        variant="primary"
                        disabled={problem !== undefined}
                        onPress={() => save(index === undefined ? [...phrases, cleanPhrase(phrase)] : phrases.map((it, i) => i === index ? cleanPhrase(phrase) : it))}
                    />
                    {index !== undefined && others.length > 0 && <AlertActionButton text="Remove" variant="destructive" onPress={() => save(others)} />}
                    <AlertActionButton text="Cancel" variant="secondary" onPress={onDone} />
                </>
            }
        />
    );
}

/** onDone is called after the editor was closed, because it closes everything that is below it */
export function PhraseList({ storage, onDone = () => { } }: { storage: PhraseStorage; onDone?(): void; }) {
    const { Button, TableRow, TableRowGroup, TableSwitchRow, Text } = valenced.discord.design.Design;
    const { View } = valenced.react.ReactNative;
    storage.use();
    const engine = useEngine();
    const { isOn, phrases, isShuffled } = getPhrases(storage);
    const delivery = getDelivery();
    const change = (changes: Partial<PhraseSettings>) => { storage.set({ phrases: { ...getPhrases(storage), ...changes } }); };
    const edit = (index?: number) => showAlert(<PhraseEditor storage={storage} index={index} onDone={onDone} />);
    return (
        <View style={{ gap: 16 }}>
            <Text variant="text-md/medium" color="text-default">{PHRASES.text}</Text>
            {isOn && delivery && !delivery.isWorking(DEFAULT_PHRASE) && (
                <>
                    <Text variant="text-md/medium" color="text-feedback-warning">{PHRASES.notWorking}</Text>
                    <Button text="Try again" variant="secondary" onPress={delivery.reset} />
                </>
            )}
            {isOn && engine && !delivery && <Text variant="text-md/medium" color="text-feedback-warning">{PHRASES.unsupported}</Text>}
            <TableRowGroup>
                <TableSwitchRow label="Use phrases" subLabel={PHRASES.off} value={isOn} onValueChange={(value: boolean) => change({ isOn: value })} />
            </TableRowGroup>
            {isOn && (
                <TableRowGroup title="Phrases">
                    {phrases.map((phrase, i) => <TableRow key={`${i} ${phrase}`} label={phrase} subLabel={getProblem(phrase, phrases.slice(0, i))} arrow onPress={() => edit(i)} />)}
                    {phrases.length < MAX_PHRASES && <TableRow label="Add phrase" icon={<PlusIcon />} onPress={() => edit()} />}
                </TableRowGroup>
            )}
            {isOn && !getValidPhrases(phrases).length && <Text variant="text-sm/medium" color="text-muted">{PHRASES.noneValid(DEFAULT_PHRASE)}</Text>}
            {isOn && phrases.length > 1 && (
                <TableRowGroup>
                    <TableSwitchRow label="Shuffle" subLabel={PHRASES.shuffle} value={isShuffled} onValueChange={(value: boolean) => change({ isShuffled: value })} />
                </TableRowGroup>
            )}
        </View>
    );
}

function PlusIcon() {
    const { TableRowAssetIcon } = valenced.components;
    return <TableRowAssetIcon name="PlusSmallIcon" />;
}

const openPhrases = (storage: PhraseStorage) => {
    const { View } = valenced.react.ReactNative;
    openLongSheet(PHRASES.title, (
        <View style={{ padding: 16 }}>
            <PhraseList storage={storage} onDone={() => openPhrases(storage)} />
        </View>
    ));
};

/** In the menu of a chat and in the settings */
export function PhrasesEntry({ storage }: { storage: PhraseStorage; }) {
    const { TableRow, TableRowGroup } = valenced.discord.design.Design;
    storage.use();
    return (
        <TableRowGroup>
            <TableRow label={PHRASES.title} subLabel={describePhrases(getPhrases(storage))} arrow onPress={() => openPhrases(storage)} />
        </TableRowGroup>
    );
}
