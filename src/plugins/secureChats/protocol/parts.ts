/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Sends texts that don't fit in one message, on desktop and on phones. Without async functions, because Hermes can lose what they return or throw

/** Discord's own queue waits for its rate limit, so an answer can take a while */
const ANSWER_LIMIT_MS = 60_000;

interface Sending<Prepared extends { rest?: string; }> {
    /** Encrypts as much of the text as fits. The user gets the text back if this rejects */
    prepare(text: string, isFirst: boolean): Promise<Prepared>;
    /** Resolves once Discord accepted the message, and rejects if it didn't */
    post(prepared: Prepared, isFirst: boolean, isLast: boolean): Promise<any>;
    /** Discord refused a part. Resolves once the user has the text back that wasn't sent, and rejects with what to tell the caller */
    giveBack(problem: { prepared: Prepared; text: string; rest: string; isUnanswered: boolean; }): Promise<never>;
}

const withLimit = (answer: Promise<any>) => {
    let timer: ReturnType<typeof setTimeout>;
    const limit = new Promise(resolve => { timer = setTimeout(() => resolve("unanswered"), ANSWER_LIMIT_MS); });
    const stop = () => clearTimeout(timer);
    answer.then(stop, stop);
    return Promise.race([answer, limit]);
};

/** Messages in the same chat wait for each other until they are handed over to Discord, and for all parts of a long one */
export function createSender() {
    const turns = new Map<string, Promise<void>>();

    return <Prepared extends { rest?: string; }>(channelId: string, text: string, { prepare, post, giveBack }: Sending<Prepared>): Promise<any> => {
        const before = turns.get(channelId) ?? Promise.resolve();
        let finish!: () => void;
        const turn = new Promise<void>(resolve => { finish = resolve; });
        turns.set(channelId, turn);
        turn.then(() => { if (turns.get(channelId) === turn) turns.delete(channelId); });

        const sendPart = (left: string, isFirst: boolean): Promise<any> => prepare(left, isFirst).then(prepared => {
            const { rest } = prepared;
            const answer = new Promise(resolve => { resolve(post(prepared, isFirst, rest === undefined)); });
            if (rest === undefined) {
                // Discord's queue keeps the order from here on
                finish();
                return answer;
            }
            return withLimit(answer).then(result => result === "unanswered" ? "unanswered" : result?.ok === false ? "refused" : "sent", () => "refused").then(state =>
                state === "sent" ? sendPart(rest, false) : giveBack({ prepared, text: left, rest, isUnanswered: state === "unanswered" })
            );
        });

        const sent = before.then(() => sendPart(text, true));
        sent.then(finish, finish);
        return sent;
    };
}
