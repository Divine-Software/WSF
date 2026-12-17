import { b64Decode, b64Encode } from '@divine/commons';
import { AuthenticationInfo, Authorization, ServerAuthorization, WWWAuthenticate } from '@divine/headers';
import { AuthScheme, AuthSchemeError, AuthSchemeRequest, PasswordCredentials } from '../auth-schemes.ts';

/** A helper implementation of {@link PasswordCredentials} for 'Basic' HTTP authentication. */
export class BasicCredentials implements PasswordCredentials {
    identity: string;
    secret:   string;

    /**
     * Constructs a new BasicCredentials/PasswordCredentials object.
     *
     * @param username  The user name, to be stored in {@link identity}.
     * @param password  The user password, to be stored in {@link secret}.
     */
    constructor(username: string, password: string) {
        this.identity = username;
        this.secret   = password;
    }
}

/**
 * The `basic` AuthScheme provides support for ['Basic' HTTP Authentication](https://tools.ietf.org/html/rfc7617).
 */
export class BasicAuthScheme extends AuthScheme<PasswordCredentials> {
    constructor(scheme = 'Basic') {
        super(scheme);
    }

    /**
     * Utility method to encode a username/password pair according to the 'Basic' HTTP Authentication scheme.
     *
     * @param credentials  The credentials to encode.
     * @returns            A Base64-encoded string with the username and password separated with a colon.
     */
    static encodeCredentials(credentials: PasswordCredentials): string {
        return b64Encode(`${credentials.identity}:${credentials.secret}`);
    }

    /**
     * Utility method to decode encoded 'Basic' HTTP Authentication credentials into a username/password pair.
     *
     * @param credentials  Base64-encoded credentials to decode.
     * @returns            A PasswordCredentials object or `undefined` if the credentials could not be decoded.
     */
    static decodeCredentials(credentials?: string): PasswordCredentials | undefined {
        const [, username, password] = /([^:]*):?(.*)/.exec(b64Decode(credentials ?? '')) ?? [undefined, undefined, undefined];

        return username !== undefined && password !== undefined ? { identity: username, secret: password } : undefined;
    }

    override async createAuthorization(challenge?: WWWAuthenticate, request?: AuthSchemeRequest, _payload?: Uint8Array): Promise<Authorization | undefined> {
        const credentials = await this._retrieveCredentials({ authScheme: this, challenge, request });
        const proxyHeader = challenge?.isProxyHeader() ?? this.proxy;

        return credentials ? new Authorization(`${this._scheme} ${BasicAuthScheme.encodeCredentials(credentials)}`, proxyHeader) : undefined;
    }

    override async verifyAuthorization(authorization: Authorization | undefined, request?: AuthSchemeRequest, _payload?: Uint8Array): Promise<string> {
        const untrusted = BasicAuthScheme.decodeCredentials(this._assertCompatibleAuthHeader(authorization)?.credentials);

        if (!untrusted) {
            throw new AuthSchemeError(`No credentials provided.`, await this._createChallenge(authorization));
        }

        const trusted = await this._verifyCredentials({ authScheme: this, identity: untrusted.identity, authorization, request });

        if (trusted === true) {
            return untrusted.identity;
        } else if (!trusted || !AuthScheme.safeCompare(BasicAuthScheme.encodeCredentials(untrusted), BasicAuthScheme.encodeCredentials(trusted))) {
            throw new AuthSchemeError(`Invalid password.`, await this._createChallenge(authorization));
        } else {
            return trusted.identity;
        }
    }

    override verifyAuthenticationInfo = undefined;

    protected override _isCompatibleCredentials(credentials: PasswordCredentials): boolean {
        return typeof credentials.identity === 'string' && typeof credentials.secret === 'string';
    }
}

AuthScheme.register('basic', BasicAuthScheme);
