/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button, TextButton } from "@components/Button";
import { ErrorCard } from "@components/ErrorCard";
import { Flex } from "@components/Flex";
import { Heading } from "@components/Heading";
import { ClockIcon, PlusIcon } from "@components/Icons";
import { Paragraph } from "@components/Paragraph";
import { Margins } from "@utils/margins";
import { classes } from "@utils/misc";
import { IconComponent, IconProps } from "@utils/types";
import { Avatar, Clickable, IconUtils, useEffect, useRef, UserStore, useState } from "@webpack/common";
import { ReactNode } from "react";

import { DisabledWarning, TurnOff, useAction, VerifySection } from "./chatParts";
import { GroupView, isSplit, Member } from "./protocol/engine";
import { ASKS_AGAIN, describeCurrent, describeGroup, describeMember, describeNoAnswer, describeOffer, describeOther, HISTORY, isIn, needsAnswer, REMOVE, sortMembers, Tone } from "./protocol/texts";
import { getEngine, setups } from "./secureChats";
import { ShieldIcon } from "./ShieldIcon";
import { disabledChats, getDisplayName } from "./store";
import { cl } from "./utils";

interface Page {
    kind: "person" | "let-in" | "remove";
    memberId: string;
}

interface PersonProps {
    channelId: string;
    view: GroupView;
    member: Member;
    open(page?: Page): void;
}

const WarningIcon: IconComponent = ({ height = 24, width = 24, className }) => (
    <svg viewBox="0 0 24 24" height={height} width={width} fill="currentColor" className={className} aria-hidden>
        <path fillRule="evenodd" clipRule="evenodd" d="M10.3 3.3a2 2 0 0 1 3.4 0l8.5 14.6a2 2 0 0 1-1.7 3.1h-17a2 2 0 0 1-1.7-3.1l8.5-14.6ZM12 8a1.2 1.2 0 0 0-1.2 1.3l.3 4.4a.9.9 0 0 0 1.8 0l.3-4.4A1.2 1.2 0 0 0 12 8Zm0 10.2a1.3 1.3 0 1 0 0-2.6 1.3 1.3 0 0 0 0 2.6Z" />
    </svg>
);

const LockIcon = ({ height = 24, width = 24, className, isOpen }: IconProps & { isOpen?: boolean; }) => (
    <svg viewBox="0 0 24 24" height={height} width={width} fill="currentColor" className={className} aria-hidden>
        <path fillRule="evenodd" clipRule="evenodd" d={`M7 10V7a5 5 0 0 1 ${isOpen ? "9.6-2l-1.9.7A3 3 0 0 0 9 7v3h9" : "10 0v3h1"}a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h1Z${isOpen ? "" : "m2 0h6V7a3 3 0 0 0-6 0v3Z"}`} />
    </svg>
);

const TONES: Record<Tone, IconComponent> = {
    good: ShieldIcon,
    waiting: ClockIcon,
    question: PlusIcon,
    warning: WarningIcon,
    muted: LockIcon
};

const OpenLockIcon = (props: IconProps) => <LockIcon {...props} isOpen />;

function StatusText({ text, tone }: { text: string; tone: Tone; }) {
    const Icon = TONES[tone];
    return (
        <span className={classes(cl("status"), cl(`tone-${tone}`))}>
            <Icon width={16} height={16} />
            <span>{text}</span>
        </span>
    );
}

const Face = ({ userId, size }: { userId: string; size: "SIZE_40" | "SIZE_56"; }) => {
    const user = UserStore.getUser(userId);
    return <Avatar size={size} src={user ? IconUtils.getUserAvatarURL(user, false, 80) : undefined} aria-hidden />;
};

function Row({ userId, name, children, button }: { userId: string; name: string; children: ReactNode; button?: ReactNode; }) {
    return (
        <li className={cl("row")}>
            <Face userId={userId} size="SIZE_40" />
            <div className={cl("row-text")}>
                <span className={cl("name")} title={name}>{name}</span>
                {children}
            </div>
            {button}
        </li>
    );
}

/** There is at most one button, and everything else is on the page of this person */
function MemberRow({ view, member, open }: PersonProps) {
    const { id, canLetIn, exchange } = member;
    const name = getDisplayName(id);
    const hasWarning = exchange?.dm.offer !== undefined;
    const isAsking = needsAnswer(member, view.state);
    const hasPage = view.state === "in" && (hasWarning || isAsking || isIn(member) || canLetIn);
    return (
        <Row
            userId={id}
            name={name}
            button={
                <>
                    {hasWarning
                        ? <Button size="small" variant="dangerPrimary" aria-label={`Check ${name}`} onClick={() => open({ kind: "person", memberId: id })}>Check</Button>
                        : isAsking && canLetIn && <Button size="small" aria-label={`Let ${name} in`} onClick={() => open({ kind: "let-in", memberId: id })}>Let in</Button>}
                    {hasPage && !hasWarning && (
                        <Clickable className={cl("more")} aria-label={`More about ${name}`} onClick={() => open({ kind: "person", memberId: id })}>
                            <svg viewBox="0 0 24 24" width={20} height={20} fill="currentColor" aria-hidden><path d="M4 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm10-2a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm8 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z" /></svg>
                        </Clickable>
                    )}
                </>
            }
        >
            <StatusText {...describeMember(member, view.state, view.hasChat)} />
        </Row>
    );
}

/** Moves the focus there, because the button that was pressed is gone */
function PageFrame({ title, memberId, children, onBack }: { title: string; memberId: string; children: ReactNode; onBack(): void; }) {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => ref.current?.focus(), []);
    const username = UserStore.getUser(memberId)?.username;
    return (
        <div ref={ref} tabIndex={-1} className={cl("page")} role="group" aria-label={title}>
            <TextButton variant="secondary" onClick={onBack}>‹ Back</TextButton>
            <div className={cl("page-head")}>
                <Face userId={memberId} size="SIZE_56" />
                <div className={cl("row-text")}>
                    <Heading tag="h3" className={cl("page-title")}>{title}</Heading>
                    {username && <span className={cl("username")}>@{username}</span>}
                </div>
            </div>
            {children}
        </div>
    );
}

function LetInPage({ channelId, member: { id, state, wish }, open }: PersonProps) {
    const { isBusy, run } = useAction();
    const name = getDisplayName(id);
    const letIn = (withHistory: boolean) => run(() => setups.letIn(channelId, name, () => getEngine()!.letIn(channelId, id, withHistory, wish)).then(() => open()));
    return (
        <PageFrame title={`Let ${name} in?`} memberId={id} onBack={() => open()}>
            {state === "asks-again" && <ErrorCard className={cl("warning")}><Paragraph>{ASKS_AGAIN(name)}</Paragraph></ErrorCard>}
            <Paragraph>{HISTORY.question(name)}</Paragraph>
            <div className={cl("choices")}>
                <Button disabled={isBusy} onClick={letIn(false)}>{HISTORY.onlyNew}</Button>
                <Button variant="secondary" disabled={isBusy} onClick={letIn(true)}>{HISTORY.alsoOld}</Button>
            </div>
            <Paragraph className={cl("hint")}>{HISTORY.warning}</Paragraph>
        </PageFrame>
    );
}

function RemovePage({ channelId, member: { id }, open }: PersonProps) {
    const { isBusy, run } = useAction();
    const name = getDisplayName(id);
    return (
        <PageFrame title={`Remove ${name}?`} memberId={id} onBack={() => open()}>
            <Paragraph>{REMOVE(name)}</Paragraph>
            <div className={cl("choices")}>
                <Button variant="dangerPrimary" disabled={isBusy} onClick={run(() => getEngine()!.removeMember(channelId, id).then(() => open()))}>Remove from this chat</Button>
                <Button variant="secondary" disabled={isBusy} onClick={() => open()}>Cancel</Button>
            </div>
        </PageFrame>
    );
}

function PersonPage({ channelId, view, member, open }: PersonProps) {
    const { isBusy, run } = useAction();
    const { id, exchange, canLetIn, canCompare } = member;
    const name = getDisplayName(id);
    const engine = getEngine()!;
    const offer = exchange?.dm.offer;
    const warning = offer && describeOffer(offer, exchange.dm, name);
    const canRead = isIn(member);
    const isAsking = needsAnswer(member, view.state) && !offer;
    return (
        <PageFrame title={name} memberId={id} onBack={() => open()}>
            <StatusText {...describeMember(member, view.state, view.hasChat)} />
            {warning && (
                <ErrorCard className={cl("warning")}>
                    <Paragraph className={Margins.bottom16}>{warning.text}</Paragraph>
                    <Flex flexWrap="wrap">
                        <Button variant="dangerPrimary" disabled={isBusy} onClick={run(() => engine.accept(exchange!.channelId, offer!, exchange!.partnerId))}>{warning.accept}</Button>
                        <Button variant="secondary" disabled={isBusy} onClick={run(() => engine.decline(exchange!.channelId, offer, exchange!.partnerId))}>{warning.decline}</Button>
                    </Flex>
                </ErrorCard>
            )}
            {!offer && !canRead && canLetIn && (
                <div className={cl("choices")}>
                    <Button disabled={isBusy} onClick={() => open({ kind: "let-in", memberId: id })}>Let in</Button>
                    {isAsking && <Button variant="secondary" disabled={isBusy} onClick={run(() => engine.ignore(channelId, id).then(() => open()))}>Ignore</Button>}
                </div>
            )}
            {isAsking && <Paragraph className={cl("hint")}>If you ignore this, others can still let {name} in.</Paragraph>}
            {!offer && canRead && exchange && canCompare && <VerifySection channelId={exchange.channelId} memberId={exchange.partnerId} state={exchange.dm} name={name} isGroup />}
            {!offer && canRead && !canCompare && <Paragraph>You can compare a code with {name} once both of you were online.</Paragraph>}
            {canRead && (
                <Button className={cl("remove")} variant="dangerSecondary" size="small" onClick={() => open({ kind: "remove", memberId: id })}>Remove from this chat…</Button>
            )}
        </PageFrame>
    );
}

const PAGES = { person: PersonPage, "let-in": LetInPage, remove: RemovePage };

function Section({ title, children }: { title: string; children: ReactNode; }) {
    return (
        <section className={Margins.top16}>
            <Heading tag="h4" className={cl("section-title")}>{title}</Heading>
            <ul className={cl("rows")}>{children}</ul>
        </section>
    );
}

interface ChatCardProps {
    title: string;
    text: string;
    warning?: string;
    button: string;
    variant: "primary" | "secondary";
    onChoose(): Promise<unknown>;
}

function ChatCard({ title, text, warning, button, variant, onChoose }: ChatCardProps) {
    const { isBusy, run } = useAction();
    return (
        <div className={cl("other")} role="group" aria-label={title}>
            <Heading tag="h5">{title}</Heading>
            <Paragraph>{text}</Paragraph>
            {warning && <Paragraph className={cl("hint")}>{warning}</Paragraph>}
            <Button size="small" variant={variant} disabled={isBusy} onClick={run(onChoose)}>{button}</Button>
        </div>
    );
}

/** The buttons are about the chats that are shown here, so they do nothing if those changed in the meantime */
function OtherChats({ channelId, view }: { channelId: string; view: GroupView; }) {
    const engine = getEngine()!;
    const selfId = UserStore.getCurrentUser().id;
    const variant = view.hasChat ? "secondary" : "primary";
    return (
        <>
            {view.state === "choose" && <ChatCard {...describeCurrent(view, getDisplayName, selfId)} variant={variant} onChoose={() => engine.stay(channelId, view.others.map(({ id }) => id))} />}
            {view.others.map(other => <ChatCard key={other.id} {...describeOther(other, view, getDisplayName, selfId)} variant={variant} onChoose={() => engine.askToJoin(channelId, other.id)} />)}
        </>
    );
}

/** Somebody else can answer at the same time, and then a page makes no sense anymore */
const isPossible = ({ kind }: Page, member: Member) => {
    const { state, canLetIn } = member;
    if (state === "joining" || state === "leaving") return false;
    return kind === "person" || (kind === "remove" ? isIn(member) : canLetIn && !isIn(member));
};

/** children are only shown below the list, and not on the page of a person */
export function GroupMenu({ channelId, children }: { channelId: string; children: ReactNode; }) {
    const { isBusy, run } = useAction();
    const [page, open] = useState<Page>();
    const engine = getEngine()!;
    const view = engine.getGroupView(channelId);
    disabledChats.use();
    const isOff = disabledChats.get(channelId);

    const member = page && view.members.find(({ id }) => id === page.memberId);
    if (page && member && view.state === "in" && isPossible(page, member)) {
        const PageOfMember = PAGES[page.kind];
        return <PageOfMember key={`${page.kind} ${page.memberId}`} channelId={channelId} view={view} member={member} open={open} />;
    }

    const { title, text, tone, action } = describeGroup(view);
    const Icon = view.state === "none" ? OpenLockIcon : TONES[tone];
    const waiting = view.members.filter(it => needsAnswer(it, view.state));
    const others = sortMembers(view.members.filter(it => !waiting.includes(it)));
    const renderRow = (it: Member) => <MemberRow key={it.id} channelId={channelId} view={view} member={it} open={open} />;
    const self = UserStore.getCurrentUser();
    const otherChats = (
        <section className={Margins.top16}>
            <Heading tag="h4" className={cl("section-title")}>Other secure chats in this group</Heading>
            <OtherChats channelId={channelId} view={view} />
        </section>
    );

    return (
        <>
            <div className={cl("summary")} role="status">
                <Icon width={32} height={32} className={cl(`tone-${tone}`)} />
                <div>
                    <Heading tag="h3">{title}</Heading>
                    <Paragraph>{text}</Paragraph>
                </div>
            </div>
            {action === "start" && <Button className={Margins.top16} disabled={isBusy} onClick={run(() => setups.setUp(channelId, () => engine.start(channelId)))}>Encrypt this group</Button>}
            {action === "ask" && <Button className={Margins.top16} disabled={isBusy} onClick={run(() => engine.askToJoin(channelId))}>Ask to be let in</Button>}
            {!view.hasChat && <OtherChats channelId={channelId} view={view} />}
            {view.state !== "none" && <DisabledWarning channelId={channelId} />}
            {isSplit(view) && otherChats}
            {waiting.length > 0 && <Section title="Waiting for your answer">{waiting.map(renderRow)}</Section>}
            {(view.state === "in" || view.state === "choose") && !isOff && <TurnOff channelId={channelId} hasKey />}
            <Section title="Members">
                <Row userId={self.id} name={`${getDisplayName(self.id)} (you)`}>
                    <StatusText {...view.state === "in" ? { text: "Can read this chat", tone: "good" } : { text: view.state === "none" || view.state === "choose" ? "Uses SecureChats" : "Can't read new messages yet", tone: "muted" }} />
                </Row>
                {others.map(renderRow)}
            </Section>
            {view.hasChat && view.others.length > 0 && !isSplit(view) && otherChats}
            {!["none", "in", "choose"].includes(view.state) && !isOff && (
                <section className={Margins.top16}>
                    <Heading tag="h4" className={cl("section-title")}>{describeNoAnswer(view).title}</Heading>
                    <Paragraph className={Margins.bottom8}>{describeNoAnswer(view).text}</Paragraph>
                    <div className={cl("choices")}>
                        {view.state !== "removed" && view.canStart && <Button variant="secondary" size="small" disabled={isBusy} onClick={run(() => setups.setUp(channelId, () => engine.start(channelId)))}>Start a new secure chat</Button>}
                        <Button variant="dangerSecondary" size="small" onClick={() => disabledChats.set(channelId, true)}>Turn encryption off here</Button>
                    </div>
                </section>
            )}
            {children}
        </>
    );
}
