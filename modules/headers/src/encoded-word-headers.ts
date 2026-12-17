import { decodeCharset, Record } from './private.ts';

const encodedWord = /=\?([^?\s*]+)(?:\*[^?\s]*)?\?([BbQq])\?([^?\s]*)\?=/;
const encodedWords = new RegExp(`(${encodedWord.source})(?:[ \\t\\r\\n]+${encodedWord.source})*`, 'g');

const addressSpecials = ',:;<>\\[';

// Yields [text, index, quoted-string contents]. Comments, quoted-strings, encoded-word runs, domain-literals (if `[` is a
// special) and each special are separate tokens.
function* tokenize(value: string, specials = ','): Iterable<[string, number, string | undefined]> {
    const tokens = new RegExp([
        '"((?:\\\\[\\s\\S]?|[^"\\\\])*)(?:"|$)',
        encodedWords.source,
        ...specials.includes('[') ? ['\\[(?:\\\\[\\s\\S]?|[^\\]\\\\])*\\]?'] : [],
        `\\(|[${specials}]|[^"(=${specials}]+|[\\s\\S]`,
    ].join('|'), 'g');

    for (let token = tokens.exec(value); token; token = tokens.exec(value)) {
        const [, quoted, firstWord] = token;
        let text = token[0];

        if (text === '(') {
            let depth = 1;
            let end = value.length;

            // Inside comments, quotes and encoded-words have no special meaning.
            for (const delimiter of value.slice(tokens.lastIndex).matchAll(/\\[\s\S]|[()]/g)) {
                if (delimiter[0] === '(') depth++;
                else if (delimiter[0] === ')' && --depth === 0) {
                    end = tokens.lastIndex + delimiter.index + 1;
                    break;
                }
            }

            text = value.slice(token.index, end);
            tokens.lastIndex = end;
        } else if (firstWord && token.index > 0 && !/[ \t\r\n)]/.test(value[token.index - 1])) {
            // An embedded word must not absorb a separate encoded-word that follows it.
            text = firstWord;
            tokens.lastIndex = token.index + text.length;
        }

        yield [text, token.index, quoted];
    }
}

function decodeEncodedWords(value: string): string {
    return value.replace(encodedWords, (run) => {
        try {
            // Join bytes of adjacent words with the same charset, since characters may be split between words
            const parts: Array<{ charset: string, bytes: string }> = [];

            for (const [, charset, method, text] of run.matchAll(new RegExp(encodedWord, 'g'))) {
                const bytes = method.toUpperCase() === 'B'
                    ? atob(text)
                    : text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
                const last = parts[parts.length - 1];

                if (last?.charset === charset.toLowerCase()) {
                    last.bytes += bytes;
                } else {
                    parts.push({ charset: charset.toLowerCase(), bytes });
                }
            }

            return parts.map((p) => decodeCharset(p.charset, p.bytes)).join('');
        } catch {
            return run;
        }
    });
}

function encodeEncodedWords(value: string, method: 'B' | 'Q', headerName?: string, force = false): string {
    if (!/[^\t\x20-\x7e]/.test(value) && !encodedWord.test(value) && !force) {
        return value;
    }

    const prefix   = `=?UTF-8?${method}?`;
    const overhead = prefix.length + '?='.length;
    const utf8     = (text: string) => unescape(encodeURIComponent(text));
    const encode   = method === 'B'
        ? (text: string) => btoa(utf8(text))
        // Only use the characters allowed in all contexts (RFC 2047, section 5, rule 3)
        : (text: string) => [...utf8(text)].map((c) => c === ' ' ? '_' : /[A-Za-z0-9!*+\-/]/.test(c)
            ? c
            : '=' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')).join('');

    const words: string[] = [];
    let budget  = (headerName !== undefined ? Math.min(75, 76 - headerName.length - ': '.length) : 75) - overhead;
    let chunk   = '';
    let folded  = false;

    // Iterate over code points, so multi-byte characters are never split between encoded-words
    for (const char of value) {
        if (encode(chunk + char).length > budget) {
            if (chunk) {
                words.push(prefix + encode(chunk) + '?=');
            } else {
                folded = true; // Header name too long to fit any encoded-word on the first line
            }

            budget = 75 - overhead;
            chunk  = '';
        }

        chunk += char;
    }

    if (chunk) {
        words.push(prefix + encode(chunk) + '?=');
    }

    return (folded ? '\r\n ' : '') + words.join('\r\n ');
}

/** Handles header values that may contain RFC 2047 encoded-words, such as `Subject`. */
export class EncodedWordHeader {
    private _value: string;

    /**
     * Decodes all RFC 2047 encoded-words in a header value. Whitespace between adjacent encoded-words is removed.
     * Charsets are decoded with `TextDecoder`; unknown charsets or invalid data are assumed to be Latin 1. Invalid
     * encoded-words are kept as-is.
     *
     * @param unparsed   The header value, or another EncodedWordHeader to copy.
     * @param headerName The header name. Only its length is used, to fit the first encoded-word on the first line.
     */
    constructor(unparsed: string | EncodedWordHeader, public readonly headerName: string) {
        if (typeof unparsed !== 'string') {
            this._value = unparsed._value;
            return;
        }

        this._value = decodeEncodedWords(unparsed);
    }

    /** @returns The decoded header value. */
    get value(): string {
        return this._value;
    }

    /**
     * Encodes the header value as UTF-8 RFC 2047 encoded-words, folded so that no encoded-word exceeds 75 characters
     * and no line exceeds 76 characters (assuming the header is written as `${headerName}: ${value}`).
     *
     * Unless `force` is set, printable ASCII and tabs are returned unchanged if they don't resemble an encoded-word.
     * Control characters are not validated.
     *
     * @param method `B` for base64 or `Q` for the quoted-printable-like encoding.
     * @param force  Always encode the value, even if it needs no encoding.
     * @returns      The encoded value, possibly folded across multiple lines. Empty if the value is empty.
     */
    toString(method: 'B' | 'Q' = 'Q', force = false): string {
        return encodeEncodedWords(this._value, method, this.headerName, force);
    }
}

function splitKeywords(unparsed: string): string[] {
    const phrases: string[] = [];
    let start = 0;

    for (const [text, index] of tokenize(unparsed)) {
        if (text === ',') {
            phrases.push(unparsed.slice(start, index));
            start = index + 1;
        }
    }

    return [...phrases, unparsed.slice(start)];
}

function parsePhrase(phrase: string): string {
    let value = '';

    for (const [text, index, quoted] of tokenize(phrase)) {
        if (quoted !== undefined) {
            value += quoted.replace(/\\([\s\S])/g, '$1');
        } else if (text.startsWith('(')) {
            if (value && !/\s$/.test(value)) value += ' ';
        } else {
            const before = index === 0 || /[ \t\r\n)]/.test(phrase[index - 1]);
            const afterIndex = index + text.length;
            const after = afterIndex === phrase.length || /[ \t\r\n(]/.test(phrase[afterIndex]);

            value += before && after ? decodeEncodedWords(text) : text;
        }
    }

    return value.trim();
}

// Returns the serialized phrase as pieces that may be separated by either a space or a fold.
function formatPhrase(phrase: string, method: 'B' | 'Q'): string[] {
    if (/[^\t\x20-\x7e]/.test(phrase) || encodedWord.test(phrase)) {
        return encodeEncodedWords(phrase, method).split('\r\n ');
    }

    const atoms = phrase.split(/[ \t]+/);
    const isPhrase = atoms.every((atom) => /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+$/.test(atom));

    // Only split before a single space, so a fold never creates a whitespace-only line
    return isPhrase ? atoms : `"${phrase.replace(/([\\"])/g, '\\$1')}"`.split(/ (?! )/);
}

// Appends a special to the last piece. Encoded-words must be separated from specials by whitespace (RFC 2047,
// section 5, rule 3), so then it becomes a piece of its own.
function attach(pieces: string[], special: string): string[] {
    const last = pieces[pieces.length - 1];

    return last === undefined || last.endsWith('?=') ? [...pieces, special] : [...pieces.slice(0, -1), last + special];
}

// Joins pieces with spaces, folding so that no line exceeds 76 characters where possible.
function foldPieces(pieces: string[], headerName: string): string {
    let column = headerName.length + 1;
    let result = '';

    for (const piece of pieces) {
        if (column > 0 && column + 1 + piece.length > 76) {
            result += '\r\n';
            column = 0;
        }

        result += ' ' + piece;
        column += 1 + piece.length;
    }

    return result.replace(/^ /, '');
}

function joinPieces<T>(items: T[], format: (item: T) => string[], separator: string): string[] {
    return items.flatMap((item, index) => index < items.length - 1 ? attach(format(item), separator) : format(item));
}

/** Handles the `Keywords` header, a comma-separated list of phrases that may contain RFC 2047 encoded-words. */
export class Keywords {
    private _keywords: string[];

    /**
     * Parses a complete, possibly folded, `Keywords` header value. Commas within quoted-strings, comments, and
     * encoded-words don't split the list. Encoded-words are decoded outside quoted-strings and comments, and comments
     * are removed.
     *
     * @param unparsed   The header value, or another Keywords instance to copy.
     * @param headerName The header name. Only its length is used, to fold the first line correctly.
     */
    constructor(unparsed: string | Keywords, public readonly headerName = 'keywords') {
        this._keywords = typeof unparsed !== 'string'
            ? [...unparsed._keywords]
            : splitKeywords(unparsed.replace(/\r?\n(?=[ \t])/g, '')).map(parsePhrase).filter((keyword) => !!keyword);
    }

    /** @returns A copy of the decoded keywords. */
    get keywords(): string[] {
        return [...this._keywords];
    }

    /** @param keywords The new decoded keywords. Empty keywords are ignored when serializing. */
    set keywords(keywords: string[]) {
        this._keywords = [...keywords];
    }

    /**
     * Serializes all keywords as a `Keywords` header value. Non-ASCII text is written as encoded-words; ASCII text
     * that isn't a phrase of atoms is written as a quoted-string. The value is folded so that no line exceeds 76
     * characters where possible (assuming the header is written as `${headerName}: ${value}`).
     *
     * @param method `B` for base64 or `Q` for the quoted-printable-like encoding.
     * @returns      The serialized header value, possibly folded across multiple lines.
     */
    toString(method: 'B' | 'Q' = 'Q'): string {
        const keywords = this._keywords.filter((keyword) => !!keyword);

        return foldPieces(joinPieces(keywords, (keyword) => formatPhrase(keyword, method), ','), this.headerName);
    }
}

// Concatenates the tokens of an addr-spec, removing comments and whitespace and unquoting quoted-strings.
function joinAddress(tokens: Array<[string, number, string | undefined]>): string {
    return tokens.map(([text, , quoted]) => quoted !== undefined
        ? quoted.replace(/\\([\s\S])/g, '$1')
        : text.startsWith('(') ? '' : text.replace(/\s+/g, '')).join('');
}

function formatAddress(address: string): string {
    if (!address) {
        return '';
    }

    const atext = `[A-Za-z0-9!#$%&'*+\\-/=?^_\`{|}~\\u0080-\\uffff]+`;
    const at = address.lastIndexOf('@');
    const local = at < 0 ? address : address.slice(0, at);

    return (new RegExp(`^${atext}(?:\\.${atext})*$`).test(local) ? local : `"${local.replace(/([\\"])/g, '\\$1')}"`)
        + (at < 0 ? '' : address.slice(at));
}

function formatMailbox(mailbox: Mailbox, method: 'B' | 'Q'): string[] {
    return mailbox.name ? [...formatPhrase(mailbox.name, method), `<${mailbox.address}>`] : [mailbox.address];
}

/** A single mailbox, such as `"Doe, John" <john@example.com>` or `john@example.com`. */
export class Mailbox {
    private _address = '';

    /** The decoded display name, or an empty string if there is none. */
    name: string;

    /** @returns The serialized addr-spec, such as `"john doe"@example.com`. UTF-8 is kept as-is. */
    get address(): string {
        return formatAddress(this._address);
    }

    /** @param address An addr-spec. Quoted local parts are decoded internally. */
    set address(address: string) {
        this._address = joinAddress([...tokenize(address, addressSpecials)]);
    }

    /**
     * Parses a single mailbox. Encoded-words in the display name are decoded, comments and whitespace are removed
     * from the address, and obsolete source routes are dropped. If there is no display name, the last comment of a
     * bare address is used instead, as in `john@example.com (John Doe)`.
     *
     * @param unparsed The mailbox, or another Mailbox instance to copy.
     */
    constructor(unparsed: string | Mailbox) {
        if (typeof unparsed !== 'string') {
            this.name    = unparsed.name;
            this._address = unparsed._address;
            return;
        }

        const tokens = [...tokenize(unparsed, addressSpecials)];
        const open   = tokens.findIndex(([text]) => text === '<');

        if (open >= 0) {
            const close = tokens.findIndex(([text], index) => index > open && text === '>');
            const route = tokens.slice(open + 1, close < 0 ? undefined : close);
            const colon = route.map(([text]) => text).lastIndexOf(':');

            this.name     = parsePhrase(unparsed.slice(0, tokens[open][1]));
            this._address = joinAddress(route.slice(colon + 1));
        } else {
            const comment = tokens.filter(([text]) => text.startsWith('(')).pop()?.[0].replace(/^\(|\)$/g, '');

            this.name     = comment ? decodeEncodedWords(comment.replace(/\\([\s\S])/g, '$1')).trim() : '';
            this._address = joinAddress(tokens);
        }
    }

    /**
     * Serializes the mailbox, without folding. Non-ASCII display names are written as encoded-words, other names
     * that aren't phrases of atoms as quoted-strings. Local parts that aren't dot-atoms are quoted. Control
     * characters are not validated.
     *
     * @param method `B` for base64 or `Q` for the quoted-printable-like encoding.
     * @returns      The serialized mailbox.
     */
    toString(method: 'B' | 'Q' = 'Q'): string {
        return formatMailbox(this, method).join(' ');
    }
}

export interface AddressGroups {
    [group: string]: Mailbox[] | undefined;
}

/** Handles address list headers, such as `From`, `To` and `Cc`, including groups. */
export class AddressHeader {
    /** All mailboxes, by group name, in header order. Mailboxes outside any group use the empty string. */
    readonly groups: AddressGroups = Record();

    /**
     * Parses a complete, possibly folded, address list. Commas and colons within quoted-strings, comments, angle
     * brackets and domain-literals don't split the list. Empty list elements are ignored, and a missing `;` ends
     * the group at the end of the value.
     *
     * @param unparsed   The header value, or another AddressHeader instance to copy.
     * @param headerName The header name. Only its length is used, to fold the first line correctly.
     */
    constructor(unparsed: string | AddressHeader, public readonly headerName: string) {
        if (typeof unparsed !== 'string') {
            for (const [group, mailboxes] of Object.entries(unparsed.groups)) {
                this.setGroup(group, mailboxes);
            }

            return;
        }

        const value = unparsed.replace(/\r?\n(?=[ \t])/g, '');
        let group: string | undefined;
        let start = 0;
        let angle = false;

        const add = (end?: number) => {
            const mailbox = new Mailbox(value.slice(start, end));
            const name    = group ?? '';

            if (mailbox.name || mailbox.address) {
                this.groups[name] = [...this.groups[name] ?? [], mailbox];
            }
        };

        for (const [text, index] of tokenize(value, addressSpecials)) {
            if (text === '<' || text === '>') {
                angle = text === '<';
            } else if (angle) {
                continue;
            } else if (text === ':' && group === undefined) {
                group = parsePhrase(value.slice(start, index));
                start = index + 1;
                this.groups[group] = this.groups[group] ?? [];
            } else if (text === ',' || text === ';') {
                add(index);
                start = index + 1;
                group = text === ';' ? undefined : group;
            }
        }

        add();
    }

    /** @returns All mailboxes in all groups, including those outside any group, as a flat list. */
    get mailboxes(): Mailbox[] {
        return Object.values(this.groups).flatMap((mailboxes) => mailboxes ?? []);
    }

    /** @param mailboxes The new mailboxes, outside any group. All existing groups and mailboxes are removed. */
    set mailboxes(mailboxes: Array<string | Mailbox>) {
        for (const group of Object.keys(this.groups)) {
            delete this.groups[group];
        }

        this.setGroup('', mailboxes);
    }

    group(name: string): Mailbox[] | undefined;
    group(name: string, fallback: Mailbox[]): Mailbox[];
    group(name: string, fallback?: Mailbox[]): Mailbox[] | undefined {
        return this.groups[name] ?? fallback;
    }

    /**
     * Sets or removes the mailboxes of a group. The mailboxes are copied.
     *
     * @param name      The group name, or the empty string for mailboxes outside any group.
     * @param mailboxes The new mailboxes, or `undefined` to remove the group.
     * @returns         This header.
     */
    setGroup(name: string, mailboxes: Array<string | Mailbox> | undefined): this {
        if (mailboxes !== undefined) {
            this.groups[name] = mailboxes.map((m) => new Mailbox(m));
        }
        else {
            delete this.groups[name];
        }

        return this;
    }

    /**
     * Serializes the address list, in group order, folded so that no line exceeds 76 characters where possible
     * (assuming the header is written as `${headerName}: ${value}`). Empty groups are written as `name:;`, empty
     * mailboxes are ignored.
     *
     * @param method `B` for base64 or `Q` for the quoted-printable-like encoding.
     * @returns      The serialized header value, possibly folded across multiple lines.
     */
    toString(method: 'B' | 'Q' = 'Q'): string {
        const items = Object.entries(this.groups).flatMap(([group, mailboxes = []]) => {
            const list = mailboxes.filter((m) => m.name || m.address);

            return group
                ? [attach([...attach(formatPhrase(group, method), ':'), ...joinPieces(list, (m) => formatMailbox(m, method), ',')], ';')]
                : list.map((m) => formatMailbox(m, method));
        });

        return foldPieces(joinPieces(items, (item) => item, ','), this.headerName);
    }
}
