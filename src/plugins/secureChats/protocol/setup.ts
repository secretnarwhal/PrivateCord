/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// What the menu of a chat shows while encryption is set up there. It goes on while the menu is closed

import { Engine, isSplit, Progress } from "./engine";
import { NO_KEY_ID } from "./handshake";
import { SETUP } from "./texts";

/** Most of the time it is done before that, and then it would only flash */
const SHOW_DELAY_MS = 500;
/** How long the menu still says that it is done */
const DONE_MS = 60_000;

export interface Setup {
    title: string;
    text: string;
    /** From 0 to 1 */
    part: number;
    state: "running" | "done" | "failed";
    retry?(): void;
}

type Step = Exclude<Progress["step"], "older">;

interface Entry {
    title: string;
    state: Setup["state"];
    step: Step;
    part: number;
    isShown: boolean;
    /** Encryption was only turned off, or a new key is made */
    wasReady: boolean;
    endedAt?: number;
    retry?(): void;
}

interface Options {
    getEngine(): Engine | undefined;
    now(): number;
    wait(ms: number): Promise<unknown>;
    onChange(): void;
}

/** From where to where the bar goes in each step. Reading can take long, and the others are about one message */
const PARTS: Record<Step, [number, number]> = { reading: [0.05, 0.6], creating: [0.7, 0.7], checking: [0.85, 0.85] };

const isReady = (engine: Engine, channelId: string) => {
    const { dm, group } = engine.getRecord(channelId) ?? {};
    if (group) {
        const view = engine.getGroupView(channelId);
        // If nobody else can read it, the menu says so, and "Ready" would hide that
        return view.state === "in" && !isSplit(view);
    }
    const isStarting = [dm?.pending?.base, dm?.ready?.session.base].includes(NO_KEY_ID) || dm?.approval !== undefined;
    return dm?.session !== undefined && !dm.offer && !isStarting;
};

export function createSetups({ getEngine, now, wait, onChange }: Options) {
    const entries = new Map<string, Entry>();

    /** state is undefined if the menu says enough without this */
    const run = (channelId: string, title: string, action: () => Promise<unknown>, getEnd: (entry: Entry, hasFailed: boolean) => Entry["state"] | undefined) => {
        const engine = getEngine()!;
        const entry: Entry = { title, state: "running", step: "reading", part: 0, isShown: false, wasReady: isReady(engine, channelId) };
        entries.set(channelId, entry);
        const unsubscribe = engine.subscribe(() => {
            const { step, part = 0 } = engine.getProgress(channelId) ?? {};
            if (!step || step === "older") return;
            const [from, to] = PARTS[step];
            const reached = from + (to - from) * part;
            if (reached <= entry.part) return;
            Object.assign(entry, { step, part: reached });
            onChange();
        });
        wait(SHOW_DELAY_MS).then(() => {
            entry.isShown = true;
            onChange();
        });

        const end = (hasFailed: boolean) => {
            unsubscribe();
            if (entries.get(channelId) !== entry) return;
            const state = getEnd(entry, hasFailed);
            if (state) Object.assign(entry, { state, endedAt: now() });
            else entries.delete(channelId);
            onChange();
        };
        return action().then(() => end(false), error => {
            end(true);
            throw error;
        });
    };

    /** Resolves when it is over, also if it failed, because the menu says so */
    const setUp = (channelId: string, action: () => Promise<unknown>): Promise<void> => {
        if (entries.get(channelId)?.state === "running") return Promise.resolve();
        return run(channelId, SETUP.title, action, (entry, hasFailed) => {
            if (hasFailed) {
                entry.isShown = true;
                entry.retry = () => { setUp(channelId, action); };
                return "failed";
            }
            // Otherwise the menu says what is missing, for example that somebody has to answer
            const engine = getEngine();
            if (!entry.isShown || !engine || !isReady(engine, channelId)) return;
            entry.title = SETUP.done;
            return "done";
        }).catch(error => console.error("SecureChats", error));
    };

    return {
        setUp,

        /** Rejects if it fails, because the user may have to decide again */
        letIn: (channelId: string, name: string, action: () => Promise<unknown>) => run(channelId, SETUP.lettingIn(name), action, () => undefined),

        /** Somebody let the user in */
        onLetIn(channelId: string) {
            entries.set(channelId, { title: SETUP.letIn, state: "done", step: "checking", part: 1, isShown: true, wasReady: false, endedAt: now() });
            onChange();
        },

        get(channelId: string): Setup | undefined {
            const entry = entries.get(channelId);
            const engine = getEngine();
            if (!entry?.isShown || !engine) return;
            const { title, state, step, part, wasReady, endedAt = 0, retry } = entry;
            const isOld = now() - endedAt > DONE_MS;
            switch (state) {
                case "running": return { title, state, part, text: SETUP.steps[step] };
                case "failed":
                    // The engine tries again by itself too
                    if (isReady(engine, channelId) && engine.isUpToDate(channelId) && (isOld || !wasReady)) return;
                    return { title: SETUP.failed, state, part, text: SETUP.problems[step], retry };
                case "done":
                    if (isOld || !isReady(engine, channelId)) return;
                    return { title, state, part: 1, text: engine.getProgress(channelId)?.step === "older" ? SETUP.steps.older : SETUP.ready };
            }
        },

        /** The user saw how it ended */
        close(channelId: string) {
            if (entries.get(channelId)?.state === "done") entries.delete(channelId);
        },

        clear: () => entries.clear()
    };
}
