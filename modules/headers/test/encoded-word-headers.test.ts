import { AddressHeader, EncodedWordHeader, Keywords, Mailbox } from '../src';

describe('the EncodedWordHeader class', () => {
    it('decodes encoded-words', () => {
        expect.assertions(4);
        expect(new EncodedWordHeader('=?UTF-8?Q?Hall=C3=A5_d=C3=A4r?= och =?utf-8?b?8J+YgA==?=', 'Subject').value).toBe('Hallå där och 😀');
        expect(new EncodedWordHeader('=?ISO-8859-1*sv?Q?Hall=E5?= \r\n =?UTF-8?Q?_d=C3=A4r?=', 'Subject').value).toBe('Hallå där');
        expect(new EncodedWordHeader('=?UTF-8?Q?=F0=9F?= =?UTF-8?Q?=98=80?=', 'Subject').value).toBe('😀');
        expect(new EncodedWordHeader('=?UTF-8?B?!!!?= =?UTF-8?Q?a?b?=', 'Subject').value).toBe('=?UTF-8?B?!!!?= =?UTF-8?Q?a?b?=');
    });

    it('decodes other charsets with TextDecoder', () => {
        expect.assertions(3);
        expect(new EncodedWordHeader('=?windows-1251?Q?=CF=F0=E8=E2=E5=F2?=', 'Subject').value).toBe('Привет');
        expect(new EncodedWordHeader('=?ISO-2022-JP?B?GyRCJEskTyQ3GyhC?=', 'Subject').value).toBe('にはし');
        expect(new EncodedWordHeader('=?x-unknown?Q?Hall=E5?=', 'Subject').value).toBe('Hallå');
    });

    it('encodes only when needed, unless forced', () => {
        expect.assertions(4);
        expect(new EncodedWordHeader('hello\tworld', 'Subject').toString()).toBe('hello\tworld');
        expect(new EncodedWordHeader('hello', 'Subject').toString('B', true)).toBe('=?UTF-8?B?aGVsbG8=?=');
        expect(new EncodedWordHeader('Hallå där', 'Subject').toString('Q')).toBe('=?UTF-8?Q?Hall=C3=A5_d=C3=A4r?=');
        expect(new EncodedWordHeader('å', 'X'.repeat(70)).toString('Q')).toBe('\r\n =?UTF-8?Q?=C3=A5?=');
    });

    it('encodes ASCII text that looks like an encoded-word to preserve round-trips', () => {
        expect.assertions(3);
        const source  = '=?UTF-8?Q?=3D=3FUTF-8=3FQ=3Fx=3F=3D?=';
        const value   = new EncodedWordHeader(source, 'Subject').value;
        const encoded = new EncodedWordHeader(source, 'Subject').toString();
        const decoded = new EncodedWordHeader(encoded, 'Subject');

        expect(encoded).not.toBe(value);
        expect(decoded.value).toBe(value);
        expect(decoded.toString()).toBe(encoded);
    });

    it('round-trips long values within RFC 2047 limits', () => {
        expect.assertions(6);
        for (const method of ['B', 'Q'] as const) {
            const value   = 'Hallå där 😀 '.repeat(20);
            const encoded = new EncodedWordHeader(value, 'Subject').toString(method);
            const lines   = `Subject: ${encoded}`.split('\r\n');

            expect(lines.every((line) => line.length <= 76)).toBe(true);
            expect(encoded.match(/=\?[^?]*\?[BQ]\?[^?]*\?=/g)!.every((word) => word.length <= 75)).toBe(true);
            expect(new EncodedWordHeader(encoded, 'Subject').value).toBe(value);
        }
    });

    it('parses keyword lists without splitting commas inside phrases', () => {
        expect.assertions(3);
        const keywords = new Keywords('=?UTF-8?Q?caf=C3=A9?=, "research, development", plain (comment, ignored)');

        expect(keywords.keywords).toEqual(['café', 'research, development', 'plain']);
        expect(keywords.toString()).toBe('=?UTF-8?Q?caf=C3=A9?= , "research, development", plain');
        expect(new Keywords('one, "two, three", four (five, six)').keywords).toEqual(['one', 'two, three', 'four']);
    });

    it('parses a complete, folded header value', () => {
        expect.assertions(1);
        expect(new Keywords('one,\r\n =?UTF-8?Q?caf=C3=A9?= ,\r\n\t"two, three"').keywords).toEqual(['one', 'café', 'two, three']);
    });

    it('sets keywords and folds the complete list', () => {
        expect.assertions(5);
        const keywords = new Keywords('');
        const values = ['ä'.repeat(30), 'b'.repeat(70), 'quoted, text with  spaces '.repeat(4).trim(), 'ö'];

        keywords.keywords = values;
        const serialized = keywords.toString();

        expect(serialized).toContain('\r\n');
        expect(`Keywords: ${serialized}`.split('\r\n').every((line) => line.length <= 76 && /\S/.test(line))).toBe(true);
        expect(new Keywords(serialized).keywords).toEqual(values);
        expect(new Keywords(serialized).toString()).toBe(serialized);
        const custom = new Keywords(serialized, 'X-Long-Custom-Keywords-Header').toString();
        expect(`X-Long-Custom-Keywords-Header: ${custom}`.split('\r\n').every((line) => line.length <= 76)).toBe(true);
    });

    it('does not decode encoded-word syntax inside a quoted keyword', () => {
        expect.assertions(4);
        const keyword = new Keywords('"=?UTF-8?Q?x?="');

        expect(keyword.keywords).toEqual(['=?UTF-8?Q?x?=']);
        expect(keyword.toString()).toBe('=?UTF-8?Q?=3D=3FUTF-8=3FQ=3Fx=3F=3D?=');
        for (const method of ['B', 'Q'] as const) {
            expect(new Keywords(keyword.toString(method)).keywords).toEqual(keyword.keywords);
        }
    });

    it('handles nested comments and escaped delimiters when parsing keywords', () => {
        expect.assertions(2);
        const source = String.raw`one (outer " (middle (inner, ignored)) \) still), "two, \"three\" and \\four", five`;
        const keywords = new Keywords(source);
        const values = ['one', String.raw`two, "three" and \four`, 'five'];

        expect(keywords.keywords).toEqual(values);
        expect(new Keywords(keywords.toString()).keywords).toEqual(values);
    });

    it('keeps encoded-word runs intact while checking phrase boundaries', () => {
        expect.assertions(2);
        const source = '=?UTF-8?Q?one,two?=, =?UTF-8?Q?three?=\r\n\t=?UTF-8?Q?_four?=, prefix=?UTF-8?Q?x?= =?UTF-8?Q?tail?=';

        expect(new Keywords(source).keywords).toEqual(['one,two', 'three four', 'prefix=?UTF-8?Q?x?= tail']);
        expect(new Keywords('=?UTF-8?Q?first?= =?UTF-8?Q?_second?=, (comment)=?UTF-8?Q?third?= =?UTF-8?Q?_fourth?=').keywords)
            .toEqual(['first second', 'third fourth']);
    });
});

describe('the Mailbox class', () => {
    it('parses and serializes a single mailbox', () => {
        expect.assertions(6);
        expect(new Mailbox('John Q. Public <john@example.com>').toString()).toBe('"John Q. Public" <john@example.com>');
        const mailbox = new Mailbox('=?UTF-8?Q?=C3=85sa?= <"åsa doe"@example.se>');
        expect([mailbox.name, mailbox.address]).toEqual(['Åsa', '"åsa doe"@example.se']);
        expect(mailbox.toString()).toBe('=?UTF-8?Q?=C3=85sa?= <"åsa doe"@example.se>');
        mailbox.address = '"john doe"@example.com';
        expect(mailbox.address).toBe('"john doe"@example.com');
        const commented = new Mailbox('john . doe @ example.com (John =?UTF-8?Q?D=C3=B6e?=)');
        expect([commented.name, commented.address]).toEqual(['John Döe', 'john.doe@example.com']);
        expect(new Mailbox('<@relay.example,@other.example:c@[IPv6:::1]>').toString()).toBe('c@[IPv6:::1]');
    });
});

describe('the AddressHeader class', () => {
    const source = '"Doe, John" <john@example.com>, Team: a@x.com, (c) b@x.com (Bee);,\r\n =?UTF-8?Q?=C3=85sa?= <"åsa doe"@example.se>, , undisclosed-recipients:;';
    const groups = {
        '':                       [{ name: 'Doe, John', address: 'john@example.com' }, { name: 'Åsa', address: '"åsa doe"@example.se' }],
        'Team':                   [{ name: '', address: 'a@x.com' }, { name: 'Bee', address: 'b@x.com' }],
        'undisclosed-recipients': [],
    };
    const groupData = (header: AddressHeader) => Object.fromEntries(
        Object.entries(header.groups).map(([group, mailboxes]) => [
            group,
            mailboxes?.map(({ name, address }) => ({ name, address })),
        ]),
    );

    it('parses groups and mailboxes', () => {
        expect.assertions(5);
        const header = new AddressHeader(source, 'to');

        expect(groupData(header)).toEqual(groups);
        expect(header.group('Team')?.map(({ name, address }) => ({ name, address }))).toEqual(groups.Team);
        expect(header.group('Missing', [])).toEqual([]);
        expect(header.mailboxes.map((m) => m.address)).toEqual(['john@example.com', '"åsa doe"@example.se', 'a@x.com', 'b@x.com']);
        expect(new AddressHeader('undisclosed-recipients:;', 'to').toString()).toBe('undisclosed-recipients:;');
    });

    it('replaces all groups when setting mailboxes', () => {
        expect.assertions(2);
        const header = new AddressHeader(source, 'to');

        header.mailboxes = ['a@x.com', new Mailbox('Bee <b@x.com>')];

        expect(groupData(header)).toEqual({ '': [{ name: '', address: 'a@x.com' }, { name: 'Bee', address: 'b@x.com' }] });
        expect(header.toString()).toBe('a@x.com, Bee <b@x.com>');
    });

    it('serializes groups and folds the complete list', () => {
        expect.assertions(4);
        const header = new AddressHeader(source, 'reply-to')
            .setGroup('Ländergruppe', [`${'ö'.repeat(40)} <x@y.se>`])
            .setGroup('Team', undefined);
        const serialized = header.toString();

        expect(serialized).toContain('=?UTF-8?Q?L=C3=A4ndergruppe?= :');
        expect(serialized).not.toContain('Team');
        expect(`reply-to: ${serialized}`.split('\r\n').every((line) => line.length <= 76 && /\S/.test(line))).toBe(true);
        expect(groupData(new AddressHeader(serialized, 'reply-to'))).toEqual(groupData(header));
    });
});
