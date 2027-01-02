/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { GroupView, isSplit, Member } from "../../../src/plugins/secureChats/protocol/engine";
import { ASKS_AGAIN, describeCurrent, describeGroup, describeMember, describeNoAnswer, describeOffer, describeOther, HISTORY, isIn, needsAnswer, REMOVE, sortMembers, Tone } from "../../../src/plugins/secureChats/protocol/texts";
import { Action, Body, Chat, Code, OffWarning, Title, TurnOff } from "./chatParts";
import { PhrasesEntry } from "./Phrases";
import { getDisplayName, getEngine, getUser, setups } from "./secureChats";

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

/** The icons are only next to texts, so nothing is missing if Discord renames one. Colors are the names that Text uses */
const TONES: Record<Tone, { icon: string; color: string; }> = {
    good: { icon: "ShieldIcon", color: "text-feedback-positive" },
    waiting: { icon: "ClockIcon", color: "text-feedback-warning" },
    question: { icon: "PlusSmallIcon", color: "text-brand" },
    warning: { icon: "WarningIcon", color: "text-feedback-critical" },
    muted: { icon: "LockIcon", color: "text-muted" }
};

let useStyles: (() => Record<"summary" | "other" | "row" | "person" | Tone, object>) | undefined;

export function getStyles() {
    const { colors } = valenced.discord.common.tokens.Tokens.default;
    useStyles ??= valenced.discord.design.Design.createStyles({
        summary: { flexDirection: "row", alignItems: "center", gap: 12, padding: 16, borderRadius: 16, backgroundColor: colors.BACKGROUND_MOD_SUBTLE },
        other: { gap: 8, marginTop: 8, padding: 16, borderRadius: 16, backgroundColor: colors.BACKGROUND_MOD_SUBTLE },
        row: { flexDirection: "row", alignItems: "center", gap: 8 },
        person: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12, minHeight: 64, paddingVertical: 8 },
        ...Object.fromEntries(Object.entries(TONES).map(([tone, { color }]) => [tone, { tintColor: colors[color.toUpperCase().replace(/-/g, "_")] }]))
    });
    return useStyles!();
}

export function ToneIcon({ tone, icon = TONES[tone].icon, size }: { tone: Tone; icon?: string; size: number; }) {
    const { Image } = valenced.react.ReactNative;
    const styles = getStyles();
    const source = valenced.assets.getAssetIdByName(icon);
    return source === undefined ? null : <Image source={source} style={[{ width: size, height: size }, styles[tone]]} />;
}

function StatusText({ text, tone }: { text: string; tone: Tone; }) {
    const { Text } = valenced.discord.design.Design;
    const { View } = valenced.react.ReactNative;
    return (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <ToneIcon tone={tone} size={16} />
            <Text variant="text-sm/medium" color={TONES[tone].color} style={{ flexShrink: 1 }}>{text}</Text>
        </View>
    );
}

function Face({ userId, size }: { userId: string; size: number; }) {
    const { Image } = valenced.react.ReactNative;
    const avatar = getUser(userId)?.avatar;
    const path = avatar ? `avatars/${userId}/${avatar}.png?size=128` : `embed/avatars/${Number((BigInt(userId) >> 22n) % 6n)}.png`;
    return <Image source={{ uri: `https://cdn.discordapp.com/${path}` }} style={{ width: size, height: size, borderRadius: size / 2 }} />;
}

/** The button is next to the part that opens a page, because screen readers don't find buttons in buttons */
function Row({ userId, name, status, button, onPress }: {
    userId: string;
    name: string;
    status: { text: string; tone: Tone; };
    button?: React.ReactNode;
    onPress?(): void;
}) {
    const { Text } = valenced.discord.design.Design;
    const { TouchableOpacity, View } = valenced.react.ReactNative;
    const styles = getStyles();
    return (
        <View style={styles.row}>
            <TouchableOpacity
                style={styles.person}
                disabled={!onPress}
                onPress={onPress}
                accessible
                accessibilityRole={onPress ? "button" : undefined}
                accessibilityLabel={`${name}, ${status.text}`}
            >
                <Face userId={userId} size={40} />
                <View style={{ flex: 1 }}>
                    <Text variant="text-md/semibold" color="text-default" numberOfLines={1}>{name}</Text>
                    <StatusText {...status} />
                </View>
                {onPress && !button && <Text variant="text-lg/medium" color="text-muted">›</Text>}
            </TouchableOpacity>
            {button}
        </View>
    );
}

function MemberRow({ view, member, open }: PersonProps) {
    const { Button, Text } = valenced.discord.design.Design;
    const { TouchableOpacity } = valenced.react.ReactNative;
    const { id, canLetIn, exchange } = member;
    const name = getDisplayName(id);
    const hasWarning = exchange?.dm.offer !== undefined;
    const canAnswer = needsAnswer(member, view.state) && canLetIn;
    const openPerson = () => open({ kind: "person", memberId: id });
    const hasPage = view.state === "in" && (hasWarning || canLetIn || isIn(member) || needsAnswer(member, view.state));
    return (
        <Row
            userId={id}
            name={name}
            status={describeMember(member, view.state, view.hasChat)}
            onPress={hasPage ? openPerson : undefined}
            button={hasWarning
                ? hasPage && <Button size="sm" variant="destructive" text="Check" accessibilityLabel={`Check ${name}`} onPress={openPerson} />
                : canAnswer && (
                    <>
                        <Button size="sm" text="Let in" accessibilityLabel={`Let ${name} in`} onPress={() => open({ kind: "let-in", memberId: id })} />
                        <TouchableOpacity style={{ padding: 12 }} accessibilityRole="button" accessibilityLabel={`More about ${name}`} onPress={openPerson}>
                            <Text variant="text-xs/bold" color="text-muted">•••</Text>
                        </TouchableOpacity>
                    </>
                )}
        />
    );
}

function PageFrame({ title, memberId, children, onBack }: { title: string; memberId: string; children: React.ReactNode; onBack(): void; }) {
    const { Button, Text } = valenced.discord.design.Design;
    const { React, ReactNative: { BackHandler, View } } = valenced.react;
    const username = getUser(memberId)?.username;
    // Android's back button would close the whole menu
    React.useEffect(() => {
        const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
            onBack();
            return true;
        });
        return () => subscription.remove();
    }, []);
    return (
        <>
            <View style={{ flexDirection: "row" }}>
                <Button size="sm" variant="tertiary" text="Back" onPress={onBack} />
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <Face userId={memberId} size={56} />
                <View style={{ flex: 1 }}>
                    <Title>{title}</Title>
                    {username && <Text variant="text-sm/medium" color="text-muted">@{username}</Text>}
                </View>
            </View>
            {children}
        </>
    );
}

function LetInPage({ channelId, member: { id, state, wish }, open }: PersonProps) {
    const { Text } = valenced.discord.design.Design;
    const name = getDisplayName(id);
    const letIn = (withHistory: boolean) => () => setups.letIn(channelId, name, () => getEngine()!.letIn(channelId, id, withHistory, wish)).then(() => open());
    return (
        <PageFrame title={`Let ${name} in?`} memberId={id} onBack={() => open()}>
            {state === "asks-again" && <StatusText text={ASKS_AGAIN(name)} tone="warning" />}
            <Body>{HISTORY.question(name)}</Body>
            <Action text={HISTORY.onlyNew} onPress={letIn(false)} />
            <Action text={HISTORY.alsoOld} variant="secondary" onPress={letIn(true)} />
            <Text variant="text-sm/medium" color="text-muted">{HISTORY.warning}</Text>
        </PageFrame>
    );
}

function RemovePage({ channelId, member: { id }, open }: PersonProps) {
    const { Button } = valenced.discord.design.Design;
    const name = getDisplayName(id);
    return (
        <PageFrame title={`Remove ${name}?`} memberId={id} onBack={() => open()}>
            <Body>{REMOVE(name)}</Body>
            <Action text="Remove from this chat" variant="destructive" onPress={() => getEngine()!.removeMember(channelId, id).then(() => open())} />
            <Button text="Cancel" variant="secondary" onPress={() => open()} />
        </PageFrame>
    );
}

function Warning({ member: { id, exchange } }: PersonProps) {
    const engine = getEngine()!;
    const { channelId, partnerId, dm } = exchange!;
    const offer = dm.offer!;
    const { text, accept, decline } = describeOffer(offer, dm, getDisplayName(id));
    return (
        <>
            <Body>{text}</Body>
            <Action text={accept} variant="destructive" onPress={() => engine.accept(channelId, offer, partnerId)} />
            <Action text={decline} variant="secondary" onPress={() => engine.decline(channelId, offer, partnerId)} />
        </>
    );
}

function PersonPage(props: PersonProps) {
    const { channelId, view, member, open } = props;
    const { Button, Text } = valenced.discord.design.Design;
    const { id, exchange, canLetIn, canCompare } = member;
    const name = getDisplayName(id);
    const offer = exchange?.dm.offer;
    const canRead = isIn(member);
    const isAsking = needsAnswer(member, view.state) && !offer;
    return (
        <PageFrame title={name} memberId={id} onBack={() => open()}>
            <StatusText {...describeMember(member, view.state, view.hasChat)} />
            {offer && <Warning {...props} />}
            {!offer && !canRead && canLetIn && <Button text="Let in" onPress={() => open({ kind: "let-in", memberId: id })} />}
            {isAsking && (
                <>
                    <Action text="Ignore" variant="secondary" onPress={() => getEngine()!.ignore(channelId, id).then(() => open())} />
                    <Text variant="text-sm/medium" color="text-muted">If you ignore this, others can still let {name} in.</Text>
                </>
            )}
            {!offer && canRead && (exchange && canCompare
                ? <Code channelId={exchange.channelId} memberId={exchange.partnerId} state={exchange.dm} name={name} isGroup />
                : <Body>You can compare a code with {name} once both of you were online.</Body>)}
            {canRead && <Button text="Remove from this chat…" variant="secondary" onPress={() => open({ kind: "remove", memberId: id })} />}
        </PageFrame>
    );
}

const PAGES = { person: PersonPage, "let-in": LetInPage, remove: RemovePage };

function Section({ title, children }: { title: string; children: React.ReactNode; }) {
    const { Text } = valenced.discord.design.Design;
    const { View } = valenced.react.ReactNative;
    return (
        <View style={{ paddingTop: 8 }}>
            <Text variant="text-sm/semibold" color="text-muted" accessibilityRole="header">{title}</Text>
            {children}
        </View>
    );
}

interface ChatCardProps {
    title: string;
    text: string;
    warning?: string;
    button: string;
    variant?: string;
    onChoose(): Promise<unknown>;
}

function ChatCard({ title, text, warning, button, variant, onChoose }: ChatCardProps) {
    const { Text } = valenced.discord.design.Design;
    const { View } = valenced.react.ReactNative;
    return (
        <View style={getStyles().other}>
            <Text variant="text-md/semibold" color="text-default">{title}</Text>
            <Body>{text}</Body>
            {warning && <Text variant="text-sm/medium" color="text-muted">{warning}</Text>}
            <Action text={button} variant={variant} onPress={onChoose} />
        </View>
    );
}

/** The buttons are about the chats that are shown here, so they do nothing if those changed in the meantime */
function OtherChats({ channelId, view }: { channelId: string; view: GroupView; }) {
    const engine = getEngine()!;
    const selfId: string = valenced.discord.flux.Stores.UserStore.getCurrentUser().id;
    const variant = view.hasChat ? "secondary" : undefined;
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

export function GroupMenu(chat: Chat) {
    const { channelId, useIsOff, setOff } = chat;
    const { Button } = valenced.discord.design.Design;
    const { React, ReactNative: { View } } = valenced.react;
    const [page, open] = React.useState<Page>();
    const isOff = useIsOff();
    const engine = getEngine()!;
    const view = engine.getGroupView(channelId);

    const member = page && view.members.find(({ id }) => id === page.memberId);
    if (page && member && view.state === "in" && isPossible(page, member)) {
        const PageOfMember = PAGES[page.kind];
        return <PageOfMember key={`${page.kind} ${page.memberId}`} channelId={channelId} view={view} member={member} open={open} />;
    }

    const { title, text, tone, action } = describeGroup(view);
    const waiting = view.members.filter(it => needsAnswer(it, view.state));
    const others = sortMembers(view.members.filter(it => !waiting.includes(it)));
    const renderRow = (it: Member) => <MemberRow key={it.id} channelId={channelId} view={view} member={it} open={open} />;
    const selfId: string = valenced.discord.flux.Stores.UserStore.getCurrentUser().id;
    const otherChats = <Section title="Other secure chats in this group"><OtherChats channelId={channelId} view={view} /></Section>;

    return (
        <>
            <View style={getStyles().summary}>
                <ToneIcon tone={tone} icon={view.state === "none" ? "LockUnlockedIcon" : undefined} size={32} />
                <View style={{ flex: 1 }}>
                    <Title>{title}</Title>
                    <Body>{text}</Body>
                </View>
            </View>
            {action === "start" && <Action text="Encrypt this group" onPress={() => setups.setUp(channelId, () => engine.start(channelId))} />}
            {action === "ask" && <Action text="Ask to be let in" onPress={() => engine.askToJoin(channelId)} />}
            {!view.hasChat && <OtherChats channelId={channelId} view={view} />}
            {view.state !== "none" && <OffWarning {...chat} />}
            {isSplit(view) && otherChats}
            {waiting.length > 0 && <Section title="Waiting for your answer">{waiting.map(renderRow)}</Section>}
            {(view.state === "in" || view.state === "choose") && <TurnOff {...chat} />}
            {/* Above the members, so that nobody has to scroll to get out of this */}
            {!["none", "in", "choose"].includes(view.state) && !isOff && (
                <>
                    <Title>{describeNoAnswer(view).title}</Title>
                    <Body>{describeNoAnswer(view).text}</Body>
                    {view.state !== "removed" && view.canStart && <Action text="Start a new secure chat" variant="secondary" onPress={() => setups.setUp(channelId, () => engine.start(channelId))} />}
                    <Button text="Turn encryption off here" variant="secondary" onPress={() => setOff(true)} />
                </>
            )}
            <Section title="Members">
                <Row
                    userId={selfId}
                    name={`${getDisplayName(selfId)} (you)`}
                    status={view.state === "in" ? { text: "Can read this chat", tone: "good" } : { text: view.state === "none" || view.state === "choose" ? "Uses SecureChats" : "Can't read new messages yet", tone: "muted" }}
                />
                {others.map(renderRow)}
            </Section>
            {view.state !== "none" && <PhrasesEntry storage={chat.storage} />}
            {view.hasChat && view.others.length > 0 && !isSplit(view) && otherChats}
        </>
    );
}
