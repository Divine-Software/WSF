import { PasswordCredentials } from '../auth-schemes.ts';

export interface HawkCredentials extends PasswordCredentials {
    algorithm: 'sha1' | 'sha256';
}
