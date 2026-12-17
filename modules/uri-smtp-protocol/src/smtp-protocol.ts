import { isJSON, isOneOf, Record, throwError } from '@divine/commons';
import { AddressHeader, ContentType, Mailbox, WWWAuthenticate } from '@divine/headers';
import { BasicAuthScheme, IOError, Metadata, MimeMessageLike, ParamsSelector, Parser, URI, URIParams, Wrap } from '@divine/uri';
import { randomUUID } from 'crypto';
import { hostname } from 'os';
import { SecureContextOptions } from 'tls';
import SMTPConnection, { SMTPConnectionSendInfo } from './private/smtp-connection.js';

// [RFC 2045](https://www.rfc-editor.org/info/rfc2045/): MIME Format of Internet Message Bodies
// [RFC 2047](https://www.rfc-editor.org/info/rfc2047/): MIME Message Header Extensions for Non-ASCII Text
// [RFC 2231](https://www.rfc-editor.org/info/rfc2231/): MIME Parameter Value and Encoded Word Extensions
// [RFC 5322](https://www.rfc-editor.org/info/rfc5322/): Internet Message Format
// [RFC 6531](https://www.rfc-editor.org/info/rfc6531/): SMTP Extension for Internationalized Email
// [RFC 6532](https://www.rfc-editor.org/info/rfc6532/): Internationalized Email Headers
// [RFC 6854](https://www.rfc-editor.org/info/rfc6854/): Update to Internet Message Format to Allow Group Syntax in the "From:" and "Sender:" Header Fields

/** SMTP-specific Params. */
export interface SMTPParams extends URIParams {
    hostname?: string;
    port?: number;
    timeout?: number;

    domain?: string;
    startTLS?: boolean | undefined;

    /** SSL/TLS parameters. */
    tls?: SecureContextOptions & {
        /** Override the SNI server name. Set to `''` to disable SNI. */
        servername?: string;
    }
}

/** Provides configuration parameters for {@link SMTPURI}. */
export interface SMTPParamsSelector extends ParamsSelector {
    params: SMTPParams;
}

export interface SMTPResponse {
    ehlo?:    string[];
    accepted: string[];
    rejected: string[];
    response: string;
}

    /**
 * SMTP, SMTPS and LMTP transport. Rejects `8bit` and `binary` on the outer message; nested parts are not checked.
 */
export class SMTPURI extends URI {
    constructor(uri: URI) {
        super(uri);

        if (this.port && !this.hostname) {
            throw new TypeError(`URI ${this}: Port without host not allowed.`);
        } else if (this.pathname && this.pathname !== '/') {
            throw new TypeError(`URI ${this}: UNIX sockets not supported.`);
        } else if (this.hash !== '') {
            throw new TypeError(`URI ${this}: Fragment parts not allowed.`);
        }
    }

    override async append<T, D = unknown>(data: D, sendCT: ContentType | string, recvCT?: undefined): Promise<Wrap<T> & Metadata> {
        if (recvCT !== undefined) {
            throw new TypeError(`URI ${this}: append: recvCT argument is not supported.`);
        }

        sendCT = ContentType.create(sendCT, 'message/rfc822');

        if (sendCT.baseType === 'message' && !(isJSON(data) && ('headers' in data || 'value' in data))) {
            throw new TypeError(`URI ${this}: append: ${sendCT.type} data must be a MimeMessageLike object.`);
        }

        const smtp = this._getBestSelector<SMTPParamsSelector>(this.selectors.params)?.params;
        const host = decodeURIComponent(this.hostname.replace(/^\[(.*)\]$/, '$1') /* IPv6 */) || smtp?.hostname;
        const port = Number(this.port) || smtp?.port || (
                     this.protocol === 'lmtp:'  ? 24  :
                     this.protocol === 'smtps:' ? 465 :
                     25);

        const qp = {
            'from':         this.searchParams.get('from')             ?? undefined,
            'to':           this.searchParams.getAll('to').join(',')  || undefined,
            'cc':           this.searchParams.getAll('cc').join(',')  || undefined,
            'bcc':          this.searchParams.getAll('bcc').join(',') || undefined,
            'subject':      this.searchParams.get('subject')          ?? undefined,
        };

        const mime = sendCT.baseType === 'message'
            ? { ...data as MimeMessageLike }
            : {
                headers: {
                    ...qp,
                    'content-type': sendCT.toString(),
                },
                value: data ,
            };

        mime.headers = Record(mime.headers, true /* Make a copy, all lowercase */);

        // QPs always override message headers
        const to   = new AddressHeader(qp.to   ?? mime.headers?.['to']   ?? '', 'to');
        const cc   = new AddressHeader(qp.cc   ?? mime.headers?.['cc']   ?? '', 'cc');
        const bcc  = new AddressHeader(qp.bcc  ?? mime.headers?.['bcc']  ?? '', 'bcc');
        delete mime.headers['bcc'];

        mime.headers['mime-version'] ??= '1.0';
        mime.headers['date']         ??= new Date().toUTCString();
        mime.headers['from']         ??= qp.from;
        mime.headers['message-id']   ??= `<${randomUUID()}@${smtp?.domain ?? hostname()}>`;

        if (isOneOf(mime.headers['content-transfer-encoding']?.trim().toLowerCase(), ['8bit', 'binary'])) {
            throw new TypeError(`SMTP does not support Content-Transfer-Encoding: ${mime.headers['content-transfer-encoding']?.trim().toLowerCase()}; use base64 instead.`);
        }

        const [message] = Parser.serialize(mime, sendCT.baseType === 'message' ? sendCT : 'message/rfc822');

        const conn = new SMTPConnection({
            host, port,
            servername:         smtp?.tls?.servername,
            connectionTimeout:  smtp?.timeout,
            name:               smtp?.domain,

            lmtp:               this.protocol === 'lmtp:',
            secure:             this.protocol === 'smtps:',
            tls:                smtp?.tls,
            ignoreTLS:          smtp?.startTLS === false ? true : undefined,
            opportunisticTLS:   false, // Fail on STARTTLS failure; allow plaintext if unadvertised
            requireTLS:         smtp?.startTLS === true  ? true : undefined,

            logger:             smtp?.console,
            transactionLog:     true,
        });

        // Hacks: Nodemailer treats '' as no servername, and only negotiates SMTPUTF8 for non-ASCII envelope addresses
        const internals = conn as unknown as { _supportedExtensions: string[], _sendCommand: (str: string, logStr?: string) => void };
        const sendCommand = internals._sendCommand;

        if (smtp?.tls?.servername === '') {
            conn.servername = false;
        }

        try {
            await new Promise((resolve, reject) => conn.on('error', reject).connect((err) => err ? reject(err) : resolve(err)));

            if (sendCT.type === 'message/global') {
                if (!internals._supportedExtensions.includes('SMTPUTF8')) {
                    throw new IOError(`URI ${this}: Server does not support SMTPUTF8, required by message/global.`);
                }

                internals._sendCommand = (str, logStr) => sendCommand.call(conn, /^MAIL FROM:/.test(str) && !/ SMTPUTF8\b/.test(str) ? `${str} SMTPUTF8` : str, logStr);
            }

            const headers = Record(mime.headers, true /* Make all lowercase */);
            const auth = conn.allowsAuth
                ? await this._getAuthorization({ method: this.protocol.slice(0, -1), url: this, headers: Object.entries(headers) }, message, WWWAuthenticate.create('basic'))
                : undefined;

            if (auth?.scheme === 'basic') {
                const { identity, secret } = BasicAuthScheme.decodeCredentials(auth.credentials) ?? {};
                await new Promise((resolve, reject) => conn.on('error', reject).login({ user: identity, pass: secret }, (err) => err ? reject(err) : resolve(err)));
            } else if (auth) {
                throw this._makeIOError(`Unsupported auth scheme: ${auth.scheme}`);
            }

            const from = new Mailbox(qp.from ?? mime.headers?.['from'] ?? '').address || throwError(new TypeError(`URI ${this}: No 'from' address`));
            const rcpt = [...to.mailboxes, ...cc.mailboxes, ...bcc.mailboxes].map(m => m.address);

            const info = await new Promise<SMTPConnectionSendInfo>((resolve, reject) => conn.send({ from, to: rcpt }, message, (err, info) => err ? reject(err) : resolve(info)));

            conn.quit();

            const  { ehlo, accepted, rejected, response } = info;
            return { ehlo, accepted, rejected, response } as unknown as Wrap<T> & Metadata;
        } catch (err) {
            conn.close();
            throw err;
        }
    }
}

URI
    .register('smtp:',   SMTPURI)
    .register('smtps:',  SMTPURI)
    .register('lmtp:',   SMTPURI)
;
