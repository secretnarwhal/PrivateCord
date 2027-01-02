/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { ErrorCard } from "@components/ErrorCard";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { DeleteIcon } from "@components/Icons";
import { Paragraph } from "@components/Paragraph";
import { Margins } from "@utils/margins";
import { classes } from "@utils/misc";
import { RenderModalProps } from "@vencord/discord-types";
import { Modal, openModal, TextInput, useState } from "@webpack/common";

import { isSingle } from "./protocol/carrier";
import { cleanPhrase, DEFAULT_PHRASE, defaultPhrases, describePhrases, getPhraseProblem, getValidPhrases, MAX_PHRASES, PhraseSettings } from "./protocol/phrases";
import { PHRASES } from "./protocol/texts";
import { getDelivery, useEngine } from "./secureChats";
import { settings } from "./settings";
import { cl } from "./utils";

function PhraseRow({ phrase, problem, canRemove, isNew, onChange, onRemove }: {
    phrase: string;
    problem: string | undefined;
    canRemove: boolean;
    isNew: boolean;
    onChange(phrase: string): void;
    onRemove(): void;
}) {
    return (
        <li>
            <div className={cl("phrase")}>
                <div className={cl("phrase-input")}>
                    <TextInput
                        value={phrase}
                        placeholder={PHRASES.placeholder}
                        aria-label={PHRASES.placeholder}
                        aria-invalid={problem !== undefined}
                        autoFocus={isNew}
                        onChange={onChange}
                    />
                </div>
                <Button variant="dangerSecondary" size="iconOnly" aria-label={`Remove ${phrase || "phrase"}`} disabled={!canRemove} onClick={onRemove}>
                    <DeleteIcon width={16} height={16} />
                </Button>
            </div>
            {problem && <span className={cl("phrase-problem")} role="alert">{problem}</span>}
        </li>
    );
}

function PhrasesModal({ rootProps }: { rootProps: RenderModalProps; }) {
    // It edits its own copy, because the settings only have it after a round trip
    const [{ isOn, phrases, isShuffled }, setState] = useState<PhraseSettings>(() => ({ ...defaultPhrases, ...settings.plain.phrases }));
    const [hasAdded, setHasAdded] = useState(false);
    useEngine();
    const delivery = getDelivery();

    const change = (changes: Partial<PhraseSettings>) => {
        const changed = { isOn, phrases, isShuffled, ...changes };
        setState(changed);
        settings.store.phrases = changed;
    };
    const getProblem = (phrase: string, i: number) => getPhraseProblem(phrase, phrases.slice(0, i))
        ?? (delivery?.isWorking(DEFAULT_PHRASE) && isSingle(cleanPhrase(phrase)) && !delivery.isWorking(cleanPhrase(phrase)) ? PHRASES.singleNotWorking : undefined);

    return (
        <Modal {...rootProps} title={PHRASES.title}>
            <Paragraph>{PHRASES.text}</Paragraph>
            {isOn && delivery && !delivery.isWorking(DEFAULT_PHRASE) && (
                <ErrorCard className={cl("warning")}>
                    <Paragraph className={Margins.bottom8}>{PHRASES.notWorking}</Paragraph>
                    <Button size="small" variant="secondary" onClick={delivery.reset}>Try again</Button>
                </ErrorCard>
            )}
            <div className={Margins.top16}>
                <FormSwitch title="Use phrases" description={PHRASES.off} value={isOn} onChange={value => change({ isOn: value })} hideBorder />
            </div>
            {isOn && (
                <>
                    <Heading tag="h4" className={classes(Margins.top16, cl("section-title"))}>Phrases</Heading>
                    <ul className={cl("phrases")}>
                        {phrases.map((phrase, i) => (
                            <PhraseRow
                                key={i}
                                phrase={phrase}
                                problem={getProblem(phrase, i)}
                                canRemove={phrases.length > 1}
                                isNew={hasAdded && i === phrases.length - 1}
                                onChange={value => change({ phrases: phrases.map((it, j) => j === i ? value : it) })}
                                onRemove={() => {
                                    setHasAdded(false);
                                    change({ phrases: phrases.filter((_, j) => j !== i) });
                                }}
                            />
                        ))}
                    </ul>
                    {!getValidPhrases(phrases).length && <Paragraph className={classes(Margins.top8, cl("hint"))}>{PHRASES.noneValid(DEFAULT_PHRASE)}</Paragraph>}
                    <Button
                        className={Margins.top8}
                        variant="secondary"
                        size="small"
                        disabled={phrases.length >= MAX_PHRASES}
                        onClick={() => {
                            setHasAdded(true);
                            change({ phrases: [...phrases, ""] });
                        }}
                    >
                        Add phrase
                    </Button>
                    {phrases.length > 1 && (
                        <div className={Margins.top16}>
                            <FormSwitch title="Shuffle" description={PHRASES.shuffle} value={isShuffled} onChange={value => change({ isShuffled: value })} hideBorder />
                        </div>
                    )}
                </>
            )}
        </Modal>
    );
}

export const openPhrasesModal = () => void openModal(props => <PhrasesModal rootProps={props} />);

/** In the menu of a chat and in the settings */
export function PhrasesEntry() {
    const { phrases } = settings.use(["phrases"]);
    return (
        <section className={classes(Margins.top16, cl("phrases-entry"))}>
            <div className={cl("row-text")}>
                <Heading tag="h4">{PHRASES.title}</Heading>
                <span className={cl("phrases-summary")}>{describePhrases({ ...defaultPhrases, ...phrases })}</span>
            </div>
            <Button variant="secondary" size="small" aria-label={`Change ${PHRASES.title.toLowerCase()}`} onClick={openPhrasesModal}>Change</Button>
        </section>
    );
}
