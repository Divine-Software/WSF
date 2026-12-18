/* eslint-disable no-control-regex */
import { asError, isJSON, Record } from '@divine/commons';
import { AddressHeader, ContentDisposition, ContentType, EncodedWordHeader, Keywords } from '@divine/headers';
import Dicer from '@indutny/dicer';
import { randomBytes } from 'crypto';
import { Readable } from 'stream';
import { URLSearchParams } from 'url';
import { Encoder } from '../encoders.ts';
import { Parser, StringParser } from '../parsers.ts';
import { CacheURI } from '../protocols/cache.ts';
import { URI } from '../uri.ts';
import { FIELDS, Finalizable, FINALIZE, StringParams, unwrap, WithFields } from '../uri-types.ts';

const rfc2047Types     = /^(?:message\/(?:rfc822|partial|external-body|news)|multipart\/(?!form-data$)[^/]+)$/;
const rfc6532Types     = /^message\/global(?:-headers)?$/;
const compositeTypes   = /^(?:multipart\/|message\/(?!global))/;
const addressHeaders   = /^(?:(?:resent-)?(?:from|sender|to|cc|bcc)|reply-to)$/;
const asciiOnlyHeaders = /^(?:(?:resent-)?(?:date|message-id)|in-reply-to|references|return-path|received|mime-version|content-(?:id|range|transfer-encoding))$/;

/** A basic string key-value record. */
export interface FormData extends WithFields<FormField> {
    /** Both keys and values are strings. */
    [key: string]: string | undefined;
}

/** A basic string key-value field. */
export interface FormField {
    /** The name of the field. */
    name:        string;

    /** The value of the field. */
    value:       string;
}

/** A multi-part key-value record. */
export interface MultiPartData extends WithFields<MultiPartField>, Finalizable {
    /** Like {@link FormData}, keys are strings but the value may be files and {@link MultiPartData} as well. */
    [key: string]: string | URI | MultiPartData;
}

/** A multi-part key-value field. */
export interface MultiPartField {
    /** The name of the field. Note that the name is actually optional. */
    name?:        string;

    /** The media type of the value. */
    type:         ContentType;

    /** Multi-part keys may contain additional headers, available in this record. */
    headers:      StringParams;

    /** The value of the filed. */
    value:        string | URI | MultiPartData;
}

/** A MIME message. */
export interface MimeMessage extends Finalizable {
    /** The media type of the value. */
    type:    ContentType,

    /** MIME messages may contain additional headers, available in this record. */
    headers: StringParams;

    /** The message body. */
    value:   string | URI | MimeMessage[];
}

/** A common interface compatible with {@link FormField}, {@link MultiPartField} and {@link MimeMessage}. */
export interface MimeMessageLike {
    /** MIME messages may contain additional headers, available in this record. */
    headers?: StringParams;

    /** The field value or message body. */
    value?:   string | URI | MimeMessage[] | MultiPartData | MultiPartField[] | unknown /* in fact, anything goes */;
}

function makeBoundary() {
    return '---=__' + randomBytes(48).toString('base64');
}

/**
 * Checks if a buffer is valid `7bit` data: no NUL or 8-bit bytes, CR and LF only as CRLF, and lines of at most 998 bytes.
 *
 * @param buffer The data to check.
 * @returns      `true` if the data is valid `7bit` data.
 */
function is7Bit(buffer: Buffer): boolean {
    let length = 0;

    for (let i = 0; i < buffer.length; ++i) {
        const byte = buffer[i];

        if (byte === 0x0d && buffer[i + 1] === 0x0a) {
            length = 0;
            ++i;
        } else if (byte === 0x00 || byte === 0x0a || byte === 0x0d || byte > 0x7f || ++length > 998) {
            return false;
        }
    }

    return true;
}

/**
 * The `application/x-www-form-urlencoded` parser uses URLSearchParams and {@link StringParser} to handle URL HTML
 * forms.
 *
 * The parsed data is a {@link FormData} object, with the key-value pairs available via {@link FIELDS}.
 */
export class FormParser extends Parser {
    async parse(stream: AsyncIterable<Buffer>): Promise<FormData> {
        const params = new URLSearchParams(await new StringParser(this.contentType).parse(stream));
        const result = Object.defineProperty(Record(), FIELDS, {
            value: [...params.entries()].map(([name, value]) => ({ name, value }))
        }) as FormData;

        for (const [name, value] of params.entries()) {
            result[name] ??= value;
        }

        return result;
    }

    serialize(data: FormData | FormField[]): Buffer {
        this._assertSerializebleData(isJSON(data) || Array.isArray(data?.[FIELDS]), data);

        const entries = (Array.isArray(data) ? data : data[FIELDS])?.map<[string, string]>((f) => [f.name, f.value])
            ?? Object.fromEntries(Object.entries(data)) /* Remove symbols */;

        return new StringParser(this.contentType).serialize(new URLSearchParams(entries));
    }
}

/**
 * The `message/*` parser handles all kinds of messages, including `message/rfc822`.
 *
 * The parsed data is a {@link MimeMessage}, but the serializer can handle any {@link MimeMessageLike} object.
 * Serialized header names are lowercase.
 *
 * For email types, a body that is not valid `7bit` data is base64-encoded, unless a `Content-Transfer-Encoding` is
 * specified or the body is itself a multipart or message (except `message/global`), whose parts are encoded
 * individually instead.
 */
export class MessageParser extends Parser {
    async parse(stream: AsyncIterable<Buffer>): Promise<MimeMessage> {
        async function *wrappedStream(boundary: string): AsyncIterable<Buffer> {
            yield Buffer.from(`\r\n--${boundary}\r\n`);
            yield* stream;
            yield Buffer.from(`\r\n--${boundary}--\r\n`);
        }

        function isMultiPartData(data: string | URI | MultiPartData): data is MultiPartData {
            return Array.isArray((data as any)?.[FIELDS]);
        }

        function multiPartToMime(data: MultiPartData): MimeMessage[] {
            return data[FIELDS]!.map((field) => ({
                type:    field.type,
                headers: field.headers,
                value:   isMultiPartData(field.value) ? multiPartToMime(field.value) : field.value,
            }));
        }

        // Fake a multipart message and use the MultiPartParser to parse the data, then convert to MimeMessage
        const boundary  = makeBoundary();
        const formType  = new ContentType('multipart/*').setParam('boundary', boundary);
        const multipart = await new MultiPartParser(formType, this.integers).parse(wrappedStream(boundary));
        const messages  = multiPartToMime(multipart);

        return { ...messages[0], [FINALIZE]: multipart[FINALIZE] }
    }

    serialize(data: MimeMessageLike): AsyncIterable<Buffer> {
        this._assertSerializebleData(isJSON(data) && ('headers' in data || 'value' in data) && (!data.headers || isJSON(data.headers)) , data);

        return this._serialize(data);
    }

    private async *_serialize(data: MimeMessageLike): AsyncIterable<Buffer> {

        // Serialize first, to give Parser a chance to update the content-type
        const headers   = Record(data.headers, true /* Make all lowercase */);
        const value     = (data.value as MultiPartData)?.[FIELDS] ?? data.value;
        const [ stream, contentType ] = value !== undefined ? Parser.withIntegers(this.integers).serialize(value, headers['content-type']) : [];

        if (contentType) { // Update CT header
            headers['content-type'] = contentType.toString();
        }

        // In email types, non-7bit leaf bodies are base64-encoded unless specified
        const email = rfc2047Types.test(this.contentType.type) || rfc6532Types.test(this.contentType.type);

        if (email && stream && !headers['content-transfer-encoding'] && !compositeTypes.test(contentType!.type) && !(Buffer.isBuffer(stream) && is7Bit(stream))) {
            headers['content-transfer-encoding'] = 'base64';
        }

        yield Buffer.from(Object.entries(headers)
            .filter(([_, v]) => v !== undefined)
            .map(([k, v]) => this._encodeHeader(k, String(v)))
            .concat(['', ''])
            .join('\r\n'));

        if (stream) {
            yield* Encoder.encode(stream, headers['content-transfer-encoding']?.toLowerCase() ?? []);
        }
    }

    /**
     * Encodes a complete header line, according to the current content type:
     *
     * * `message/rfc822` and other email types, and all multipart types except `multipart/form-data`: RFC 5322 and
     *   RFC 2047. Non-ASCII values are Q-encoded according to the kind of header. ASCII values are not re-encoded and
     *   their existing folds are kept.
     * * `message/global` and `message/global-headers`: RFC 6532. UTF-8 values and existing folds are kept.
     * * Everything else, such as `multipart/form-data` and `message/http`: Pass-through. The value, including UTF-8 and
     *   existing folds, is kept exactly as-is and lines are never folded.
     *
     * In the RFC 5322 and RFC 6532 modes, every line longer than 998 UTF-8 bytes, ASCII or not, is folded again at
     * spaces or tabs. If a line has no whitespace within its first 998 bytes, it is folded at the first whitespace
     * after the limit instead, and a line with no whitespace at all is left too long.
     *
     * @param name   The header name.
     * @param value  The raw, possibly folded, header value.
     * @throws {TypeError} If the name or value is invalid, or if a non-ASCII value cannot be encoded.
     * @returns      The header line, possibly folded across multiple lines.
     */
    private _encodeHeader(name: string, value: string): string {
        const type     = this.contentType.type;
        const unfolded = value.replace(/\r\n(?=[ \t])/g, '');
        const header   = name.toLowerCase();

        if (!/^[\x21-\x39\x3b-\x7e]+$/.test(name)) {
            throw new TypeError(`Invalid header name: ${JSON.stringify(name)}`);
        } else if (/[\x00-\x08\x0a-\x1f\x7f-\x9f]/.test(unfolded)) {
            throw new TypeError(`Invalid control character in ${name} header value.`);
        } else if (!rfc2047Types.test(type) && !rfc6532Types.test(type)) {
            return `${name}: ${value}`;
        }

        // Keep original value and folds unless the value has to be encoded
        const encoded = !/[^\t\x20-\x7e]/.test(unfolded) || rfc6532Types.test(type) ? value
            : header === 'keywords'               ? new Keywords(unfolded, name).toString('Q')
            : addressHeaders.test(header)         ? new AddressHeader(unfolded, name).toString('Q')
            : header === 'content-type'           ? new ContentType(unfolded).toString()
            : header === 'content-disposition'    ? new ContentDisposition(unfolded).toString()
            : !asciiOnlyHeaders.test(header)      ? new EncodedWordHeader(unfolded, name).toString('Q')
            : undefined;

        if (encoded === undefined) {
            throw new TypeError(`Non-ASCII characters are not allowed in ${name} header value.`);
        }

        return `${name}: ${encoded}`.split('\r\n').map((line) => {
            const folded: string[] = [];
            let bytes = Buffer.from(line);

            while (bytes.length > 998) {
                let split = Math.max(bytes.lastIndexOf(0x20, 998), bytes.lastIndexOf(0x09, 998));
                if (split <= 0) split = bytes.findIndex((c, i) => i > 0 && (c === 0x20 || c === 0x09));
                if (split <= 0) break;
                folded.push(bytes.subarray(0, split).toString());
                bytes = bytes.subarray(split);
            }

            return [...folded, bytes.toString()].join('\r\n');
        }).join('\r\n');
    }

}

interface DicerHeaders {
    [key: string]: string[] | undefined;
}

/**
 * The `multipart/*` parser handles MIME multipart messages and `multipart/form-data` HTML forms.
 *
 * The parsed data is an {@link MultiPartData} object, but and array of {@link MultiPartField} objects may also be
 * serialized by this parser.
 *
 * Files will be copied and wrapped as {@link CacheURI} objects. These temporary files can be removed by calling the
 * {@link FINALIZE} function.
 */
export class MultiPartParser extends Parser {
    static defaultContentType = ContentType.text;

    async parse(stream: AsyncIterable<Buffer>): Promise<MultiPartData> {
        const boundary = this.contentType.param('boundary');
        const values: Array<Promise<MultiPartField>> = [];
        const finalizers: Array<() => Promise<unknown>> = [];

        const saveToCache = async (type: ContentType, stream: AsyncIterable<Buffer>) => {
            const uri = CacheURI.create(type);

            finalizers.push(() => uri.remove().catch(() => { /* Ignore */ }));
            await uri.save(stream, ContentType.bytes);

            return uri;
        };

        const isParsableType = (type: ContentType) => type.baseType === 'multipart' || type.baseType === 'message' || type.type === 'text/plain';

        // Cannot use copyStream/pipeline because Dicer might not emit 'end'
        await new Promise<void>((resolve, reject) => Readable.from(stream)
            .on('error', reject)
            .pipe(new Dicer({ boundary })
            .on('error', reject)
            .on('finish', resolve)
            .on('part', (part) => {
                let partFailed = true;

                const stream = part.on('header', (rawHeaders: DicerHeaders) => {
                    partFailed = false;

                    // eslint-disable-next-line no-async-promise-executor
                    values.push(new Promise(async (resolve, reject) => {
                        try {
                            const headers     = Record(Object.entries(rawHeaders).map(([k, v]) => [k, v?.join(', ')])) satisfies StringParams;
                            const type        = ContentType.create(headers['content-type'], MultiPartParser.defaultContentType);
                            const disposition = headers['content-disposition'] && new ContentDisposition(headers['content-disposition']) || undefined;
                            const name        = disposition?.param('name');
                            const parse       = disposition?.type === 'form-data' && disposition?.filename === undefined ||
                                                disposition?.type !== 'form-data' && isParsableType(type);
                            let value: string | URI | MultiPartData;
                            const data: AsyncIterable<Buffer> = Encoder.decode(stream, headers['content-transfer-encoding'] ?? []);

                            if (parse) {
                                const parsed = await Parser.withIntegers(this.integers).parse<string | MultiPartData>(data, type);

                                if (parsed[FINALIZE]) {
                                    finalizers.push(parsed[FINALIZE]);
                                }

                                value = unwrap<string | MultiPartData>(parsed);
                            }
                            else {
                                value = await saveToCache(type, data);
                            }

                            resolve({ name, type, headers, value });
                        }
                        catch (err) {
                            reject(asError(err));
                        }
                    }));
                })
                .on('end', () => {
                    if (partFailed) {
                        values.push(Promise.reject(new Error(`Missing headers`)));
                    }
                })
            })
        ));

        const result: MultiPartData = {
            [FIELDS]:   await Promise.all(values),
            [FINALIZE]: () => Promise.all(finalizers.map(f => f())),
        };

        for (const field of result[FIELDS]!) {
            if (field.name !== undefined) {
                result[field.name] ??= field.value;
            }
        }

        return result;
    }

    serialize(data: MultiPartData | MultiPartField[]): AsyncIterable<Buffer> {
        this._assertSerializebleData(isJSON(data) || Array.isArray(data?.[FIELDS]), data);

        // Ensure we always have a valid boundary once this method returns!
        this.contentType.setParam('boundary', this.contentType.param('boundary') ?? makeBoundary());

        return this._serialize(data);
    }

    private async *_serialize(data: MultiPartData | MultiPartField[]): AsyncIterable<Buffer> {
        const type     = MultiPartParser.defaultContentType;
        const headers  = Record();
        const entries  = Array.isArray(data) ? data : data[FIELDS]
                         ?? Object.entries(data).map(([name, value]) => ({ name, value, type, headers }));
        const boundary = this.contentType.param('boundary')!;

        for (const entry of entries) {
            yield Buffer.from(`\r\n--${boundary}\r\n`);
            yield* new MessageParser(this.contentType, this.integers).serialize(entry);
        }

        yield Buffer.from(`\r\n--${boundary}--\r\n`);
    }
}

Parser
    .register('application/x-www-form-urlencoded', FormParser)
    .register(/^message\/.*/,                      MessageParser)
    .register(/^multipart\/.*/,                    MultiPartParser)
;
