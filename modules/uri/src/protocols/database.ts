import { AsyncIteratorAdapter, esxxEncoder, isOneOf, isTemplateStringsLike, mapped, Record } from '@divine/commons';
import { ContentType } from '@divine/headers';
import { Barrier, Signal } from '@divine/synchronization';
import { SecureContextOptions } from 'tls';
import { DBCallback, DBConnection, DBConnectionPool, DBReference } from '../database-driver.ts';
import { DBSessionSelector, invalidCharacter, isDatabaseTransactionParams, isDBCallback } from '../private/database-utils.ts';
import { URIParams } from '../selectors.ts';
import { IOError, ParamsSelector, uri, URI, SafeURIString } from '../uri.ts';
import { BasicTypes, FIELDS, Metadata, Params, WithFields, Wrap, wrap } from '../uri-types.ts';

/**
 * Constructs a {@link DBQuery} from a template literal.
 *
 * All values/parameters will either be quoted and encoded or sent separately to the database server for processing,
 * depending on the actual database driver. Example:
 *
 * ```ts
 * const query = q`select * from table where first_name = ${firstName}`;
 * ```
 *
 * See also {@link q.quote}, {@link q.raw}, {@link q.join}, {@link q.list}, {@link q.values} and {@link q.assign} for
 * handy utility functions.
 *
 * @param  query        The query as a template string array.
 * @param  params       The query parameters. Values may be {@link DBQuery} instances themselves, or of any type supported
 *                      by the database.
 * @throws {TypeError}  If one of the parameters is `undefined`.
 * @returns             A new DBQeury object.
 */
export function q(query: TemplateStringsArray, ...params: unknown[]): DBQuery;
/**
 * Constructs a {@link DBQuery} from a query string. The string may contain `{prop}` placeholders, which will then be
 * resolved against properties in `params`.
 *
 * All values/parameters will either be quoted and encoded or sent separately to the database server for processing,
 * depending on the actual database driver. Example:
 *
 * ```ts
 * const query = q('select * from table where first_name = {name}', { name: firstName });
 * ```
 *
 * See also {@link q.quote}, {@link q.raw}, {@link q.join}, {@link q.list}, {@link q.values} and {@link q.assign} for
 * handy utility functions.
 *
 * @param  query        The query, with `{prop}` placeholders for parameters.
 * @param  params       An record with parameters, used to look up placeholders from the query. Parameters may be DBQuery
 *                      instances themselves, or of any type supported by the database.
 * @throws {TypeError}  If one of the parameters is `undefined`.
 * @returns             A new DBQeury object.
 */
export function q(query: string, params: Params): DBQuery;
// eslint-disable-next-line jsdoc/require-jsdoc
export function q(query: TemplateStringsArray | string, ...params: unknown[]): DBQuery {
    if (isTemplateStringsLike(query)) {
        return new DBQuery(query, params);
    }
    else if (typeof query === 'string' && params.length === 1 && params[0] !== null && typeof params[0] === 'object') {
        const values: unknown[] = [];

        query = esxxEncoder(query, params[0] as Params, (value) => {
            values.push(value);
            return invalidCharacter;
        });

        return new DBQuery(query.split(invalidCharacter), values);
    }
    else {
        throw new TypeError(`Arguments must be either a template string array, or a string with a params object.`)
    }
}

/**
 * Utility functions for constructing {@link DBQuery} instances, augumenting the functionality of {@link q}.
 */
// eslint-disable-next-line @typescript-eslint/no-namespace
export namespace q {
    /**
     * Constructs a {@link DBQuery} by enclosing the provied string in quotes.
     *
     * This function is used to escape SQL identifiers, like table or column names. Quotes inside the string will be encoded
     * as `""`. Example:
     *
     * ```ts
     * const table = q.quote(debit ? 'debit-table' : 'credit-table');
     * const query = q`select * from ${table} where amount > 10`;
     * ```
     *
     * @param ident  The name of a table to column to escape.
     * @returns      A (partial) DBQuery with the identified escaped.
     */
    export function quote(ident: string): DBQuery {
        return q.raw(`"${ident.replace(/"/g, '""')}"`);
    }

    /**
     * Constructs a {@link DBQuery} by taking the provided raw string as-is.
     *
     * This is useful if the database does not accept a parameter at this place in the query. However, you *must be very
     * careful* not to introduce query injection vulnerabilities when using this function! Example:
     *
     * ```ts
     * const offset = q.raw(Number(100 * page));
     * const query  = q`select * from posts limit 100 offset ${offset}`;
     * ```
     *
     * @param raw  The raw query to create. Must be trused and not be user-provided, or (very) bad things will happen
     *             eventually.
     * @returns    A (partial) DBQuery with the unparsed query.
     */
    export function raw(raw: string | number | bigint): DBQuery {
        return new DBQuery([String(raw)], []);
    }

    /**
     * Constructs a {@link DBQuery} by concatenating a list of subqueries and separating then with the provided delimiter.
     *
     * If the list of subqueries contains `undefined`, those elements will be filtered out. Example usage:
     *
     * ```ts
     * const users = [ 1, 3, 7 ];
     * const query = q`select * from users where ${q.join(' or ', users.map((u) => q`id = ${u}`))}`;
     *
     * assert(query.toString() === 'select * from users where id = «1» or id = «3» or id = «7»');
     * ```
     *
     * @param delimiter  The raw sequence to separate the queries with. Must be trused and not be user-provided, or (very)
     *                   bad things will happen eventually.
     * @param queries    The subqueries to concatenate. May contain `undefined` elements, which will simply be skipped.
     * @returns          A new DBQuery with all subqueries concatenated.
     */
    export function join(delimiter: string, queries: (DBQuery | undefined)[]): DBQuery {
        queries = queries.filter((q) => q !== undefined);

        return new DBQuery([...queries.map((_, i) => i === 0 ? '' : delimiter), ''], queries);
    }

    /**
     * Constructs a {@link DBQuery} by creating a list of the provided parameters: `(elem1, elem2, ...)`.
     *
     * This utility function is suitable for SQL `IN` clauses. If the parameter list contains `undefined`, those elements
     * will be filtered out. Example:
     *
     * ```ts
     * const users = [ 1, 3, undefined, 7 ];
     * const query = q`select * from users where id in ${q.list(users)}`;
     *
     * assert(query.toString() === 'select * from users where id in («1»,«3»,«7»)');
     * ```
     *
     * @param list  The parameters to include in the list. May contain `undefined` elements, which will simply be skipped.
     * @returns     A DBQuery suitable to be used in an SQL `IN` clause.
     */
    export function list(list: (BasicTypes | undefined)[]): DBQuery {
        list = list.filter((d) => d !== undefined);

        if (list.length === 0) {
            return new DBQuery(['()'], []);
        }
        else {
            return new DBQuery(['(', ...Array(list.length - 1).fill(','), ')'], list);
        }
    }

    /**
     * Constructs a {@link DBQuery} to be used as part of SQL `INSERT` statements.
     *
     * Given an object (or list of objects) containing the column/value pairs, constructs either the *columns* list or the
     * *values* list (or lists), or both, depending on the `parts` argument. Examples:
     *
     * ```ts
     * // Insert columns name, language, country
     * const entry = { name: 'Martin', language: 'sv', country: 'se' };
     * const query = q`insert into locale ${q.values(entry)}`;
     *
     * assert(query.toString() === 'insert into locale ("name","language","country") values («Martin»,«sv»,«se»)');
     * ```
     *
     * ```ts
     * // Insert multiple rows, but only columns name and country
     * const multi = [ { name: 'Martin', language: 'sv', country: 'se' }, { name: 'John', language: 'en', country: 'us' } ];
     * const query = q`insert into users ${q.values(multi, ['name', 'country'])}`;
     *
     * assert(query.toString() === 'insert into users ("name","country") values («Martin»,«se»),(«John»,«us»)');
     * ```
     *
     * If any of the object's values are `undefined`, the SQL `DEFAULT` keyword will be used in its place.
     *
     * @param data    The object or objects to insert. The key represents the column name and the value is the column value.
     * @param columns Specifies what keys (columns) to fetch from the data objects. Defaults to all keys from all objects.
     * @param parts   What part of the statement to generate. Use `columns` to only generate a list of column names,
     *                `values` for a list of value tuples or `expr`, the default, for the complete subexpression.
     * @param quote   The quote function to use when escaping the column names. Defaults to {@link q.quote}.
     * @returns       A DBQuery suitable to be used in an SQL `INSERT` statement.
     */
    export function values(data: Params | Params[], columns?: string[], parts: 'columns' | 'values' | 'expr' = 'expr', quote = q.quote): DBQuery {
        const params = [ data ].flat();
        const values = (param: any): DBQuery => {
            return q.join(',', columns!.map((column) => q`${vDefault(param[column])}`))
        }

        columns ??= [...new Set(params.map(Object.keys).flat())];

        return q`${ parts === 'expr' || parts === 'columns' ? q`(${ q.join(',', columns.map((column) => quote(column))) })` : q``
                }${ parts === 'expr'                        ? q` values ` : q``
                }${ parts === 'expr' || parts === 'values'  ? q.join(',', params.map((param) => q`(${ values(param) })`)) : q`` }`;
    }

    /**
     * Constructs a {@link DBQuery} to be used as part of SQL `UPDATE` statements.
     *
     * Given an object containing the column/value pairs, constructs an assignment expression that can be used as part of an
     * SQL `UPDATE` statement. Example:
     *
     * ```ts
     * const userID = 1337;
     * const entry = { name: 'Martin', language: 'sv', country: 'se' };
     * const query = q`update locale set ${q.assign(entry)} where id = ${userID}`;
     *
     * assert(query.toString() === 'update locale set "name" = «Martin»,"language" = «sv»,"country" = «se» where id = «1337»');
     * ```
     *
     * If any of the object's values are `undefined`, the SQL `DEFAULT` keyword will be used in its place.
     *
     * @param data    The object to assign. The key represents the column name and the value is the column value.
     * @param columns Specifies what keys (columns) to fetch from the data object. Defaults to all keys from the object.
     * @param quote   The quote function to use when escaping the column names. Defaults to {@link q.quote}.
     * @returns       A DBQuery suitable to be used in an SQL `UPDATE` statement.
     */
    export function assign(data: Params, columns?: string[], quote = q.quote): DBQuery {
        columns ??= Object.keys(data);

        return q.join(',', columns.map((column) => q`${quote(column)} = ${vDefault(data[column])}`));
    }
}

/**
 * Utility function for constructing relational *DB reference* filters for use in {@link DatabaseURI} fragments.
 *
 * @param op      A relation.
 * @param column  The column to compare.
 * @param value   The value to compare the column to.
 * @returns       The constructed filter, escaped correctly.
 */
export function dbRef(op: 'lt' | 'le' | 'eq' | 'ne' | 'ge' | 'gt', column: string, value: unknown): SafeURIString;
/**
 * Utility function for constructing is-included-in-set *DB reference* filters for use in {@link DatabaseURI} fragments.
 *
 * @param op      `in`
 * @param column  The column to compare.
 * @param value   A list of values to compare the column to.
 * @returns       The constructed filter, escaped correctly.
 */
export function dbRef(op: 'in', column: string, ...value: unknown[]): SafeURIString;
/**
 * Utility function for constructing null-checking *DB reference* filters for use in {@link DatabaseURI} fragments.
 *
 * @param op      `null`
 * @param column  The column to check for null.
 * @returns       The constructed filter, escaped correctly.
 */
export function dbRef(op: 'null', column: string): SafeURIString;
/**
 * Utility function for constructing constant *DB reference* filters for use in {@link DatabaseURI} fragments.
 *
 * @param op      `true` or `false`
 * @returns       The constructed filter, escaped correctly.
 */
export function dbRef(op: 'true' | 'false'): SafeURIString;
/**
 * Utility function for calling *DB reference* extendsion functions for use in {@link DatabaseURI} fragments.
 *
 * @param op      `fn`, to indicate an extension function.
 * @param name    The name of the extension function.
 * @param args    The arguments to pass to the extension function.
 * @returns       The constructed filter, escaped correctly.
 */
// eslint-disable-next-line @typescript-eslint/unified-signatures
export function dbRef(op: 'fn', name: string, ...args: unknown[]): SafeURIString;
/**
 * Utility function for constructing boolean *DB reference* filters for use in {@link DatabaseURI} fragments.
 *
 * @param op         A boolean operator (`and` or `or`).
 * @param subqueries The subqueries to combine.
 * @returns          The constructed filter, escaped correctly.
 */
export function dbRef(op: 'and' | 'or', ...subqueries: SafeURIString[]): SafeURIString;
/**
 * Utility function for constructing negated *DB reference* filters for use in {@link DatabaseURI} fragments.
 *
 * @param op       `not`
 * @param subquery The subquery to negate.
 * @returns        The constructed filter, escaped correctly.
 */
export function dbRef(op: 'not', subquery: SafeURIString): SafeURIString;
// eslint-disable-next-line jsdoc/require-jsdoc
export function dbRef(op: string, ...args: unknown[]): SafeURIString {
    if (isOneOf(op, ['and', 'not', 'or'])) {
        return uri`{${op}${args}}`;
    } else if (isOneOf(op, ['lt', 'le', 'eq', 'ne', 'ge', 'gt'])) {
        if (args.length !== 2) {
            throw new TypeError(`Just a single column and value must be provided for operator '${op}'.`);
        }

        return uri`{${op},${args[0]},${args[1]}}`;
    } else if (op === 'in') {
        return uri`{${op},${args[0]},${uri.raw(args.slice(1).map(arg => uri`${arg}`).join(','))}}`;
    } else if (op === 'null') {
        if (args.length !== 1) {
            throw new TypeError(`Just a single column must be provided for operator '${op}'.`);
        }

        return uri`{${op},${args[0]}}`;
    } else if (isOneOf(op, ['true', 'false'])) {
        if (args.length !== 0) {
            throw new TypeError(`No arguments must be provided for operator '${op}'.`);
        }

        return uri`{${op}}`;
    } else if (op === 'fn') {
        return uri`{${args[0]}[${uri.raw(args.slice(1).map(arg => uri`${arg}`).join(','))}]}`;
    } else {
        throw new TypeError(`Invalid dbRef operator: '${op} ${args}'.`);
    }
}

/** Database configuration parameters. */
export interface DBParams extends URIParams {
    /**
     * Maximum time to wait for a free connection, in milliseconds. Default is {@link DBConnectionPool.defaultTimeout}
     * (60 seconds).
     */
    timeout?: number;

    /**
     * How long an unused connection should be kept before it's closed. Default is {@link DBConnectionPool.defaultTTL}
     * (30 seconds).
     */
    ttl?: number;

    /**
     * How often the status of an unused connection should be checked. Default is
     * {@link DBConnectionPool.defaultKeepalive} (10 seconds).
     */
    keepalive?: number;

    /**
     * The maximum number of connections to use. Default is {@link DBConnectionPool.defaultMaxConnections} (10
     * connections).
     */
    maxConnections?: number;

    /** Custom options to send to the database when opening a connection. Depends on the database driver. */
    connectOptions?: object;

    /**
     * Custom queries to run when opening a new connection. This can be used to set database-specific session variables
     * or operational modes.
     */
    sessionInit?: DBQuery[];

    /**
     * A optional DB reference extension handler.
     *
     * This callback will be invoked when a DB reference filter containing an extension function is being processed,
     * with the name of the table, the function, and its arguments.
     *
     * It should return a {@link DBQuery} representing a valid SQL `WHERE` clause that implements the extension, or
     * `undefined` if the table/function is unknown.
     *
     * Example:
     *
     * ```ts
     * function myDBRefExtensionHandler(table: string[], fn: string, args: string[]): DBQuery | undefined {
     *     if (table.join('.') === 'users' && fn === 'isAdult') {
     *         return q`age >= 18`;
     *     } else {
     *         return undefined;
     *     }
     * }
     * ```
     */
    dbRefExtensionHandler?: (table: string[], fn: string, args: string[]) => DBQuery | undefined;

    /** SSL/TLS parameters. */
    tls?: SecureContextOptions & {
        /** If `false`, allow servers not in CA list. Default is `true`. */
        rejectUnauthorized?: boolean;
    }
}

/** Provides configuration parameters for {@link DatabaseURI}. */
export interface DBParamsSelector<P extends DBParams = DBParams>  extends ParamsSelector {
    params: P;
}

/** Transaction parameters. */
export interface DBTransactionParams { // NOTE: Don't forget to update isDatabaseTransactionParams()!
    /**
     * The number of times to retry the transaction in case of a deadlock. Default is
     * {@link DBConnectionPool.defaultRetries} (8 times).
     */
    retries?: number;

    /**
     * The backoff function to use when calculating the time to wait between retries. Default is
     * {@link DBConnectionPool.defaultBackoff} (exponential backoff — 100 ms, 200 ms, 400 ms etc — with random jitter).
     */
    backoff?: (count: number) => number;

    /**
     * A database-specific subquery to send as options when starting the transaction. An example would be `ISOLATION
     * LEVEL SNAPSHOT`.
     */
    options?: DBQuery;
}

/** Like {@link Metadata}, except that {@link FIELDS} is always present as well and is an array of {@link DBResult}. */
export interface DBMetadata extends Metadata, Required<WithFields<DBResult>> {
}

/** Column information. Very much like the SQL `INFORMATION_SCHEMA.COLUMNS` view. */
export interface DBColumnInfo {
    label:                      string;
    type_id?:                   number;

    table_catalog?:             string;
    table_schema?:              string;
    table_name?:                string;
    column_name?:               string;

    ordinal_position?:          number;
    column_default?:            unknown;
    is_nullable?:               boolean;
    data_type?:                 string;
    character_maximum_length?:  number;
    character_octet_length?:    number;
    numeric_precision?:         number;
    numeric_precision_radix?:   number;
    numeric_scale?:             number;
    datetime_precision?:        number;
    interval_type?:             string;
    interval_precision?:        number;
    character_set_catalog?:     string;
    character_set_schema?:      string;
    character_set_name?:        string;
    collation_catalog?:         string;
    collation_schema?:          string;
    collation_name?:            string;
    domain_catalog?:            string;
    domain_schema?:             string;
    domain_name?:               string;
    udt_catalog?:               string;
    udt_schema?:                string;
    udt_name?:                  string;
    scope_catalog?:             string;
    scope_schema?:              string;
    scope_name?:                string;
    maximum_cardinality?:       number;
    dtd_identifier?:            string;
    is_self_referencing?:       boolean;
    is_identity?:               boolean;
    identity_generation?:       string;
    identity_start?:            string;
    identity_increment?:        string;
    identity_maximum?:          string;
    identity_minimum?:          string;
    identity_cycle?:            boolean;
    is_generated?:              boolean;
    generation_expression?:     string;
    is_updatable?:              boolean;
    is_hidden?:                 boolean;
    crdb_sql_type?:             string;
    column_type?:               string;
    column_key?:                string;
    extra?:                     string;
    privileges?:                string;
    column_comment?:            string;
}

/** An IOError subclass thrown by the {@link DatabaseURI} class and its subclasses. */
export class DBError<D extends object = object> extends IOError<D> {
    /**
     * Constructs a new DBError exception.
     *
     * @template D     The type of the `data` propery.
     * @param status   A database-specific status code. Will be empty if the DB does not use custom status codes (like
     *                 the *PostgreSQL* driver does).
     * @param state    The 5 character long *SQLSTATE* variable associated with this exception (for SQL databases at
     *                 least; some databases, especially non-SQL ones, will only provide a generic state here and use
     *                 `status` instead).
     * @param message  The error message.
     * @param cause    If this error was caused by another exception, pass it here to link it.
     * @param data     Custom, per-exception information associated with the exception.
     */
    constructor(public status: string, public state: string, message: string, cause?: Error, data?: D & Metadata) {
        super(message, cause, data);
    }

    /** @returns This DBError represented as a string. */
    override toString(): string {
        return `[${this.constructor.name}: ${this.status}/${this.state} ${this.message}]`;
    }
}

/* A flattened query string with parameters. */
export class DBQuery {
    private _query: ReadonlyArray<string>;
    private _params: unknown[];

    /**
     * Constructs a new DBQuery object.
     *
     * If one of the parameters is itself a DBQuery, the query will be merged with this one at constructon time and its
     * parameters adopted.
     *
     * This constructor is semi-private: You should use {@link q}, {@link q.quote}, {@link q.raw}, {@link q.join},
     * {@link q.list}, {@link q.values} or {@link q.assign} to construct queries, or just call {@link DatabaseURI.query}
     * directly.
     *
     * @param  query        The query segments, much like a template literal string array.
     * @param  params       The parameters. There should be exactly one less parameter than query segments.
     * @throws {TypeError}  If one of the parameters is `undefined` or if a nested DBQuery is invalid.
     */
    constructor(query: ReadonlyArray<string>, params: unknown[]) {
        if (query.length !== params.length + 1) {
            throw new TypeError(`Expected exactly ${query.length - 1} parameters.`);
        }
        else {
            const myQuery: string[] = [ query[0] ];
            const myParams: unknown[] = [];

            for (let p = 0; p < query.length - 1; ++p) {
                const param = params[p];

                if (param instanceof DBQuery) {
                    if (param._query.length !== param._params.length + 1) {
                        throw new TypeError(`Nested DBQuery in param #${p} is not nestable.`);
                    }

                    myQuery[myQuery.length - 1] += param._query[0];
                    myQuery.push(...param._query.slice(1));
                    myQuery[myQuery.length - 1] += query[p + 1];
                    myParams.push(...param._params);
                }
                else if (param !== undefined) {
                    myQuery.push(query[p + 1]);
                    myParams.push(param);
                }
                else {
                    throw new TypeError(`Parameter #${p} is undefined.`);
                }
            }

            this._query = myQuery;
            this._params = myParams;
        }
    }

    /** @returns The parameters as an array */
    get params(): unknown[] {
        return this._params;
    }

    /**
     * Converts this query into a string.
     *
     * @param placeholder  A function that returns a placeholder for each parameter. Might return just `?` or
     *                     `$1`/`$2`/etc, or actually encode the parameter to make the resulting query safe for
     *                     execution.
     * @returns            The query as a string, with the parameters expanded by the `placeholder` function.
     */
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    toString(placeholder = (value: unknown, index: number, query: DBQuery) =>`«${value}»`): string {
        return this._query.reduce((query, part, index) => index === 0 ? part : `${query}${placeholder(this._params[index - 1], index - 1, this)}${part}`);
    }
}

const qDefault = q`default`;
const vDefault = (v: unknown) => v !== undefined ? v : qDefault;

interface InformationSchema extends Partial<DBColumnInfo> {
    is_visible?: boolean;
    type_name?:  string;
    remarks?:    string;
}

type PropTypeMap<Obj, PropType> = {
    [K in { [P in keyof Obj]: Required<Obj>[P] extends PropType ? P : never }[keyof Obj] ]: true
} & {
    [K in { [P in keyof Obj]: Required<Obj>[P] extends PropType ? never : P }[keyof Obj] ]?: never
}

const stringColInfoProps: PropTypeMap<InformationSchema, string> = {
    label:                    true,
    table_catalog:            true,
    table_schema:             true,
    table_name:               true,
    column_name:              true,
    data_type:                true,
    interval_type:            true,
    character_set_catalog:    true,
    character_set_schema:     true,
    character_set_name:       true,
    collation_catalog:        true,
    collation_schema:         true,
    collation_name:           true,
    domain_catalog:           true,
    domain_schema:            true,
    domain_name:              true,
    udt_catalog:              true,
    udt_schema:               true,
    udt_name:                 true,
    scope_catalog:            true,
    scope_schema:             true,
    scope_name:               true,
    dtd_identifier:           true,
    identity_generation:      true,
    identity_start:           true,
    identity_increment:       true,
    identity_maximum:         true,
    identity_minimum:         true,
    generation_expression:    true,
    crdb_sql_type:            true,
    column_type:              true,
    column_key:               true,
    extra:                    true,
    privileges:               true,
    column_comment:           true,

    // Extras
    type_name:                true,
    remarks:                  true,
}

const numericColInfoProps: PropTypeMap<InformationSchema, number> = {
    type_id:                  true,
    ordinal_position:         true,
    character_maximum_length: true,
    character_octet_length:   true,
    numeric_precision:        true,
    numeric_precision_radix:  true,
    numeric_scale:            true,
    datetime_precision:       true,
    interval_precision:       true,
    maximum_cardinality:      true,
}

const booleanColInfoProps: PropTypeMap<InformationSchema, boolean> = {
    identity_cycle:      true,
    is_generated:        true,
    is_hidden:           true,
    is_identity:         true,
    is_nullable:         true,
    is_self_referencing: true,
    is_updatable:        true,

    // Extras
    is_visible:          true,
}

/**
 * A raw database result set.
 *
 * This Array subclass hold rows of cells in a tabular format and metadata about the columns (name, type etc) in the
 * {@link columns} property. Additional metadata such as *row count*, *row key* and *total count* is also available.
 *
 * This is an abstract class. Each database driver is expected to provide a full implementation and a concrete subclass.
 */
export abstract class DBResult extends Array<unknown[]> {
    /** @returns Array: Functions return a new Array, not a DBResult. */
    static override get [Symbol.species](): typeof Array {
        return Array;
    }

    /**
     * Constructs a new DBResult.
     *
     * @param _db        The DatabaseURI this result set belongs to.
     * @param columns    Metadata abount the columns in this result set.
     * @param records    The records to adopt. May be an empty array if no actual result was produced by the query.
     * @param rowCount   The number of rows the query producing the result set affected.
     * @param rowKey     The primary key/unique row key the the query producing the result set generated.
     * @param totalCount The total number of rows available in the database for this query, ignoring any pagination.
     */
    constructor(protected _db: DatabaseURI, public readonly columns: DBColumnInfo[], records: unknown[][], public rowCount?: number, public rowKey?: string, public totalCount?: number) {
        super(records.length);
        Object.defineProperty(this, '_db', { enumerable: false });

        if (totalCount === undefined && columns[columns.length - 1]?.label === '@@total_count') {
            const i = columns.length - 1, tc = records[0]?.[i];

            if (!records.some((r) => r[i] !== tc)) {
                this.totalCount = Number(tc) || undefined;
                columns.pop();
                records.forEach((r) => r.pop());
            }
        }

        for (const c of columns) {
            for (const k of Object.keys(c) as (keyof typeof c)[]) {
                if (c[k] === undefined) {
                    delete c[k];
                }
            }
        }

        for (let r = 0, rl = records.length; r < rl; ++r) {
            this[r] = records[r];
        }
    }

    /**
     * Initially, the column metatdata will include just the bare minumum, like the label, possibly data type and the
     * origins of the value. By calling this method, the metadata will be expanded to everything that is known about the
     * column by querying the database for more information.
     *
     * The base class implementation of this method queries the `INFORMATION_SCHEMA.COLUMNS` view based on
     * {@link DBColumnInfo.table_catalog}, {@link DBColumnInfo.table_schema}, {@link DBColumnInfo.table_name} and
     * {@link DBColumnInfo.column_name}. Subclasses may override or extend this method, based on how the actual database
     * provides column metadata.
     *
     * @throws {DBError}  On database/query errors.
     * @returns           The updated/expanded column metadata (also available in {@link columns} after this call has
     * completed).
     */
    async updateColumnInfo(): Promise<DBColumnInfo[]> {
        const columns = this.columns.filter((ci) => ci.table_catalog && ci.table_schema && ci.table_name && ci.column_name)
            .map((ci) => q`(${ q.join(' and ', [
                q`table_catalog = ${ci.table_catalog}`,
                q`table_schema  = ${ci.table_schema}`,
                q`table_name    = ${ci.table_name}`,
                q`column_name   = ${ci.column_name}`,
            ]) })`);

        if (columns) {
            const colInfo = await this._db.query`select * from information_schema.columns where ${ q.join('or', columns) }`;
            const infomap: { [key: string]: InformationSchema | undefined } = Record();

            for (const _ci of colInfo) {
                const ci = this._fixColumnInfo(_ci);

                infomap[`${ci.table_catalog}:${ci.table_schema}:${ci.table_name}:${ci.column_name}`] = ci;
            }

            // Update metadata for all columns
            this.columns.forEach((ci, i) => {
                Object.assign(this.columns[i], infomap[`${ci.table_catalog}:${ci.table_schema}:${ci.table_name}:${ci.column_name}`]);
            })
        }

        return this.columns;
    }

    /**
     * A helper method for database driver implementations that converts a DBColumnInfo-like object into an actual
     * DBColumnInfo entry.
     *
     * @param    columnRow  A DBColumnInfo-like object. Keys may be non-lowercase and values may be all strings, for
     *                      instance.
     * @returns             A DBColumnInfo.
     */
    protected _fixColumnInfo(columnRow: object): Partial<DBColumnInfo> {
        const ci: InformationSchema = Record();

        for (const [_k, _v] of Object.entries(columnRow) ) {
            const k = _k.toLowerCase() as keyof InformationSchema;
            const v = _v == null || _v === undefined ? _v :
                      stringColInfoProps[k]  ? String(_v) :
                      numericColInfoProps[k] ? Number(_v) :
                      booleanColInfoProps[k] ? typeof _v === 'boolean' ? _v : (_v === 'YES' || _v === 'ALWAYS') :
                      _v;

            if (v !== null && v !== undefined) {
                ci[k] = v;
            }
        }

        // Variations
        if (Number(ci.data_type) && ci.type_name !== undefined) {
            ci.data_type = ci.type_name;
        }

        if (typeof ci.is_visible === 'boolean') {
            ci.is_hidden ??= !ci.is_visible;
        }

        if (ci.remarks !== undefined) {
            ci.column_comment ??= ci.remarks;
        }

        return ci;
    }

    /**
     * Converts this result set into a single object/record.
     *
     * The result is an object where keys are the column labels holding the values (unlike the rows in this class, where
     * each row is just an array of values).
     *
     * This method is used by {@link DatabaseURI.watch} if the event contains only a single row, which is usually the
     * case.
     *
     * @template T            The actual record type.
     * @param    fields       What to set `[FIELDS]` to. Defaults to `[ this ]`.
     * @throws   {TypeError}  If the length of this result set is not exactly 1.
     * @returns               A single record (where keys are the column labels) of the first (and only) row in the
     *                        result set.
     */
    toObject<T extends object>(fields?: DBResult[]): T & DBMetadata {
        const result = Object.defineProperty(Record(), FIELDS, { value: fields ?? [ this ] }) as any;

        if (this.length !== 1) {
            throw new TypeError(`toObject: expected 1 row, but found ${this.length} rows.`);
        }

        for (let s = this[0], h = 0, hl = this.columns.length; h < hl; ++h) {
            result[this.columns[h].label || h] = s[h];
        }

        return result;
    }

    /**
     * Converts this result set into an array of object/records.
     *
     * The result is an array of object where keys are the column labels holding the values (unlike the rows in this
     * class, where each row is just an array of values).
     *
     * This method is used by {@link DatabaseURI} to convert all result sets created by the database drivers before
     * returning them to the caller.
     *
     * @template T       The actual record type.
     * @param    fields  What to set `[FIELDS]` to. Defaults to `[ this ]`.
     * @returns          An array of records (where keys are the column labels) of all the row in the result set.
     */
    toObjects<T extends object>(fields?: DBResult[]): T[] & DBMetadata {
        const result: T[] & WithFields<DBResult> = Array<T>(this.length);
        Object.defineProperty(result, FIELDS, { value: fields ?? [ this ] });

        for (let r = 0, rl = result.length, hl = this.columns.length; r < rl; ++r) {
            const s = this[r];
            const d = result[r] = Record() as any;

            for (let h = 0; h < hl; ++h) {
                d[this.columns[h].label || h] = s[h];
            }
        }

        return result as T[] & DBMetadata;
    }
}

function toWrappedResult<T>(results: DBResult[], scope?: DBReference.Scope): Wrap<T> & DBMetadata {
    const result = results[results.length - 1].toObjects(results);

    if (scope === 'scalar' || scope === 'one') {
        if (result.length === 0) {
            return Object.defineProperty<any>(wrap(undefined), FIELDS, { value: result[FIELDS] });
        } else if (result.length === 1) {
            return scope === 'scalar'
                ? Object.defineProperty<any>(wrap(result[FIELDS][0][0]?.[0]), FIELDS, { value: result[FIELDS] })
                : Object.defineProperty<any>(wrap(result[0]),                 FIELDS, { value: result[FIELDS] });
        } else {
            throw new IOError(`Scope '${scope}' used with a multi-row result set.`, undefined, result);
        }
    } else {
        return result as unknown as Wrap<T> & DBMetadata;
    }
}

/**
 * The database URI base class defines the API for all database-specific protocols. It provides CRUD access to database
 * rows via {@link load}, {@link save}, {@link append}, {@link modify} and {@link remove}, {@link query} for executing
 * custom queries in a databases-specific query language (read "SQL") and {@link watch} for *change data capture*,
 * provided the database and driver supports it.
 *
 * Below is a list of all known supported databases:
 *
 * Database     | Database driver class
 * -------------|----------------------
 * CockroachDB  | {@link @divine/uri-postgres-protocol!PostgresURI}
 * H2           | {@link @divine/uri-jdbc-protocol!JDBCURI}†
 * MariaDB      | {@link @divine/uri-mysql-protocol!MySQLURI}
 * MySQL        | {@link @divine/uri-mysql-protocol!MySQLURI}
 * PostgreSQL   | {@link @divine/uri-postgres-protocol!PostgresURI}
 * SQL Server   | {@link @divine/uri-tds-protocol!TDSURI}
 * SQLite       | {@link @divine/uri-sqlite-protocol!SQLiteURI}
 *
 * † In theory, any JDBC-enabled database should have at least basic support, but our unit tests are only run against
 * H2.
 *
 * ## CRUD row operations with *DB references*
 *
 * In order to provide CRUD (*create*, *read*, *update* and *delete*) operations for database rows, DatabaseURI uses a
 * small expression language called *DB reference* in the URI fragment to specify what table, rows and columns to
 * access. A DB reference looks like this:
 *
 * `#` *table* \{ `[` *keys* `]` \} \{ `(` *columns* `)` \} \{ `;` *scope* \} \{ `?` *filter* \} \{ `&` *name* `=`
 * *value* ... \}
 *
 * It always starts with a hash sign, which signals the start of the URI fragment part, followed by a reference to what
 * table to access. The *table* value may actually be a forward slash-separated table path, so it's possible to specify
 * catalog and schema as well (similar to how the dot is used in SQL).
 *
 * The remaining parts of the expression are optional (well, depeneding on what operation you're trying to perform).
 *
 * The {@link save} operation may, depending on the actual database, require the primary key in order to work. The name
 * of the primary key optionally follows the table name, enclosed by square brackets. *keys* may be a comma-separated
 * list of columns, if the primary key spans multiple columns.
 *
 * In order to limit what colomns to operate on, a list of *columns*, enclosed by parentheses, may then follow. The
 * default is all columns when reading and all the columns present in the data when writing.
 *
 * Next up: *scope*. The scope can be one of `scalar` (a single cell), `one` (a single row), `unique` (distinct rows) or
 * `all` (multiple rows). It's specifies how data should be interpreted when reading or writing.
 *
 * When reading, a *filter* specifies what rows to return. The filter part begins with a question mark followed by a
 * (possible nested) expression enclosed by parentheses. Please see *Filters* below for the filter syntax.
 *
 * Finally, one or more parameters may be specified. Currently, parameters are only defined for read operations. A
 * parameter begins with an ampersand followed by the *name* of the parameter, and equals sign (`=`) and the *value*.
 * The available parameters are `order` (to specify a sort order column; precede with a dash to reverse the sort order),
 * `limit` (limit the result set size), `offset` (skip rows in the result set) and `lock` (either `read` or `write`) to
 * lock the rows returned.
 *
 * ### Filters
 *
 * Relational filters are written as `{` *relation* `,` *column* `,` *value* `}`, where *relation* is one of `lt` (less
 * than), `le` (less than or equal), `eq` (equal), `ge` (greater than or equal) and `gt` (greater than). These kinds of
 * filter expressions test a column against a fixed value.
 *
 * There are also boolean filters. To require two or more filters to all be true, write `{` `and` *filter1* ...
 * *filterN* `}`. To require only one of several filters to be true, write `{` `or` *filter1* ... *filterN* `}`. It's
 * also possible to invert a filter by writing `{` `not` *filter* `}`.
 *
 * Filters may be nested, so the following filter part of a DB reference would return all products that cost between 10
 * and 20 USD as well as those being completely free:
 *
 * ```
 * #products?{or{and{ge,amount,10}{le,amount,20}}{eq,amount,0}}
 * ```
 *
 * This syntax, while perhaps a bit exotic for both JavaScript and SQL developers, was chosen so that filters do not
 * have to be URI-encoded when beeing included in the URI fragment.
 *
 * A utility function called {@link dbRef} is provided, that can be used to construct DB reference filters
 * programmatically. But as a general rule, filters should be kept simple with just one or two relations. Otherwise,
 * it's probably better to simply write an SQL query instead.
 *
 * ### Examples
 *
 * So why use DB references? Well, they can save you a lot of work! Assuming `db` is your DatabaseURI, here are a few
 * examples.
 *
 * Insert a row:
 *
 * ```ts
 * const user = await db.$`#users`.append<User>({ name: 'Martin', language: 'sv', country: 'se' });
 * ```
 *
 * Insert multiple rows:
 *
 * ```ts
 * const users = await db.$`#users`.append<User[]>([
 *     { name: 'Martin', language: 'sv', country: 'se' },
 *     { name: 'Vilgot', language: 'es', country: 'mx' }
 * ]);
 * ```
 *
 * Retrieve a row:
 *
 * ```ts
 * const user = await db.$`#users;one?{eq,id,${userID}}`.load<User | undefined>();
 * ```
 *
 * Retrieve multiple rows:
 *
 * ```ts
 * const users = await db.$`#users?{eq,country,mx}`.load<User[]>();
 * ```
 *
 * Update one or more rows
 *
 * ```ts
 * await db.$`#users?{eq,id,${userID}}`.modify({ country: 'fi' });
 * ```
 *
 * Remove one or more rows:
 *
 * ```ts
 * await db.$`#users?{eq,id,${userID}}`.remove();
 * ```
 *
 * Some databases also supports *upsert* semantics, which means the row will be created if it doesn't exist, or updated
 * if it does.
 *
 * ```ts
 * const user = await db.$`#users`.save<User>({ id: 1337, name: 'Martin', language: 'sv', country: 'se' });
 * ```
 *
 * Depending on the database, you may have to provide the name of the primary key for this call to succeed. If the
 * database supports *upsert* both with and without a primary key, it's better to omit it.
 *
 * ```ts
 * const user = await db.$`#users[id]`.save<User>({ id: 1337, name: 'Martin', language: 'sv', country: 'se' });
 * ```
 *
 * `save`, like `append`, also accepts an array for upserting multiple rows at once.
 *
 * :::tip
 *
 * When writing data, `undefined` values will map to the SQL `DEFAULT` keyword.
 *
 * :::
 *
 * ## Custom SQL queries
 *
 * CRUD operations beside, the main interface to databases is the SQL query, and that's what the {@link query} method is
 * all about. It has a few different signatures, but most common is to use it as a tagged template literal:
 *
 * ```ts
 * const [ user ] = await db.query<User[]>`select * from users where id = ${userID}`;
 * ```
 *
 * The `query` function always returns an array. The raw {@link DBResult | result set} is available via the
 * {@link FIELDS} symbol. Sessions are handled automatically and is usually not something you will have to worry about.
 * However, since the database connections are pooled, two consecutive queries might execute on different connections.
 * To execute multiple queries in the same session, construct {@link DBQuery} objects explicitly and pass them all to
 * `query` (or use a transaction; see below):
 *
 * ```ts
 * const id = await db.query(q`insert into users (name) values ('Martin')`, q`select last_insert_id()`);
 * ```
 *
 * Note that the generated primary key is always available as {@link DBResult.rowKey}, so this particular example is a
 * bit silly.
 *
 * ## Transactions
 *
 * To execute a code block inside a transaction, pass a callback to `query`, like this:
 *
 * ```ts
 * const orderID = await db.query(async () => {
 *   const order = await db.$`orders`.append<Order>({ user_id: userID, date: new Date() });
 *   const orderID = order.order_id ?? order[FIELDS][0].rowKey; // Not all drivers support `RETURNING *`
 *   await db.$`order_lines`.append(lines.map((line) => ({ ...line, order_id: orderID }));
 *
 *   return orderID;
 * });
 * ```
 *
 * If the transaction fails (i.e., the callback throws an exception), the transaction will be automatically rolled back.
 * If it returns normally, it will be committed. Transactions may be nested, in which case *savepoints* will be used
 * instead. Like actual transactions, savepoints will also be rolled back if the nested callback throws.
 *
 * ### Deadlock handling
 *
 * Sometimes, conflicting transactions will deadlock. The database drivers will automatically handle this situation for
 * you (assuming the deadlock exception propagates back to `query`, of course) by restarting the transaction and
 * invoking the callback again. The callback actually receives a retry counter as its first argument, in case you need
 * to detect this. The first time you callback is called, this counter will be 0. Nested callbacks will receive `null`
 * instead of a number.
 *
 * This behaviour, as well as other transaction parameters like isolation level, may be customized by passing a
 * {@link DBTransactionParams} object as the first argument to `query`, before the callback.
 *
 * Deadlock handling is supported by all database drivers, and there is even custom handling for CockroachDB, which
 * automatically increases the transaction priority on retries.
 *
 * ## Change Data Capture
 *
 * Some drivers, like {@link PostgresURI}, also implement the {@link watch} method. Use this to listen for events from
 * the database and stream the results in realtime to your application. The PostgresURI class supports `LISTEN`/`NOTIFY`
 * events when using PostgreSQL and [core changefeeds](https://www.cockroachlabs.com/docs/v21.2/changefeed-for.html)
 * when using CockroachDB.
 *
 * ## Shutting down
 *
 * Call {@link close} to terminate the connection pool. Otherwise, it may take a minute or so before all idle
 * connections time out and Node.js exits.
 *
 */
export abstract class DatabaseURI extends URI {
    protected abstract _createDBConnectionPool(params: DBParamsSelector): DBConnectionPool | Promise<DBConnectionPool>;

    /**
     * Constructs a new DatabaseURI, relative to this URI, from a template string, percent-encoding all arguments.
     *
     * Example:
     *
     * ```ts
     * const base = new URI('sqlite:/tmp/demo.db');
     * const info = await base.$`#item_info?{eq,id,${item}}`.load();
     * ```
     *
     * @param  strings      The template string array.
     * @param  values       The values to be encoded.
     * @throws {TypeError}  If the resulting URI is not actually a DatabaseURI.
     * @returns             A new DatabaseURI subclass instance.
     */
    override $(strings: TemplateStringsArray, ...values: unknown[]): DatabaseURI {
        const result = super.$(strings, ...values);

        if (result instanceof DatabaseURI) {
            return result;
        }
        else {
            throw new TypeError(`When using $ on a DatabaseURI, the URI type must not change.`);
        }
    }

    /**
     * Uses the *DB reference* in this URI's fragment to retrieve one or multiple rows or a single cell from a table
     * with `SELECT`.
     *
     * @template  T          The actual type returned.
     * @param     _recvCT    Must not be used.
     * @throws    {IOError}  On I/O errors or if this URI does not have a valid *DB reference* fragment.
     * @throws    {DBError}  On database/query errors.
     * @returns              A cell, row or array of rows, with DBMetadata.
     */
    override load<T>(_recvCT?: ContentType | string): Promise<Wrap<T> & Metadata & DBMetadata> {
        return this._session(async (conn) => {
            const dbRef = await conn.reference(this);

            return toWrappedResult<T>(await conn.query(dbRef.getLoadQuery()), dbRef.scope ?? 'all');
        });
    }

    /**
     * Uses the *DB reference* in this URI's fragment to store one or multiple rows in a table using *upsert* semantics
     * (using `INSERT ... ON CONFLICT UPDATE ...` or `UPSERT`, for instance, but this depends on the database).
     *
     * @template  T          The actual type returned.
     * @template  D          The type of data to store.
     * @param     data       The data to store in a row (or an array of rows to store).
     * @param     _sendCT    Must not be used.
     * @param     _recvCT    Must not be used.
     * @throws    {IOError}  On I/O errors or if this URI does not have a valid *DB reference* fragment.
     * @throws    {DBError}  On database/query errors.
     * @returns              A row or array of rows (if the database supports it), with DBMetadata.
     */
    override save<T, D = unknown>(data: D, _sendCT?: ContentType | string, _recvCT?: ContentType | string): Promise<Wrap<T> & Metadata & DBMetadata> {
        return this._session(async (conn) => {
            const dbRef = await conn.reference(this);

            return toWrappedResult<T>(await conn.query(dbRef.getSaveQuery(data)), dbRef.scope);
        });
    }

    /**
     * Uses the *DB reference* in this URI's fragment to add one or multiple rows in a table using `INSERT`.
     *
     * @template  T          The actual type returned.
     * @template  D          The type of data to store.
     * @param     data       The data to add to the table.
     * @param     _sendCT    Must not be used.
     * @param     _recvCT    Must not be used.
     * @throws    {IOError}  On I/O errors or if this URI does not have a valid *DB reference* fragment.
     * @throws    {DBError}  On database/query errors.
     * @returns              A row or array of rows (if the database supports it), with DBMetadata.
     */
    override append<T, D = unknown>(data: D, _sendCT?: ContentType | string, _recvCT?: ContentType | string): Promise<Wrap<T> & Metadata & DBMetadata> {
        return this._session(async (conn) => {
            const dbRef = await conn.reference(this);

            return toWrappedResult<T>(await conn.query(dbRef.getAppendQuery(data)), dbRef.scope);
        });
    }

    /**
     * Uses the *DB reference* in this URI's fragment to modify one or multiple rows in a table using `UPDATE`.
     *
     * @template  T          Object.
     * @template  D          The type of the update data.
     * @param     data       The data to update in the table.
     * @param     _sendCT    Must not be used.
     * @param     _recvCT    Must not be used.
     * @throws    {IOError}  On I/O errors or if this URI does not have a valid *DB reference* fragment.
     * @throws    {DBError}  On database/query errors.
     * @returns              `[]`, with DBMetadata.
     */
    override modify<T, D = unknown>(data: D, _sendCT?: ContentType | string, _recvCT?: ContentType | string): Promise<Wrap<T> & Metadata & DBMetadata> {
        return this._session(async (conn) => {
            const dbRef = await conn.reference(this);

            return toWrappedResult<T>(await conn.query(dbRef.getModifyQuery(data)), dbRef.scope);
        });
    }

    /**
     * Uses the *DB reference* in this URI's fragment to remove one or multiple rows from a table using `DELETE`.
     *
     * @template  T          Object.
     * @param     _recvCT    Must not be used.
     * @throws    {IOError}  On I/O errors or if this URI does not have a valid *DB reference* fragment.
     * @throws    {DBError}  On database/query errors.
     * @returns              `[]`, with DBMetadata.
     */
    override remove<T>(_recvCT?: ContentType | string): Promise<Wrap<T> & Metadata & DBMetadata> {
        return this._session(async (conn) => {
            const dbRef = await conn.reference(this);

            return toWrappedResult<T>(await conn.query(dbRef.getRemoveQuery()), dbRef.scope);
        });
    }

    /**
     * Executes one or more queries in the same session.
     *
     * @template T            The actual type returned. Always an array.
     * @param    queries      The queries to execute.
     * @throws   {TypeError}  If the arguments are invalid.
     * @throws   {IOError}    On I/O errors.
     * @throws   {DBError}    On database/query errors.
     * @returns               An array of rows from the *last* query. All result sets are available as a
     *                        {@link DBResult} array via {@link FIELDS} (from the DBMetadata).
     */
    override query<T = object[]>(...queries: DBQuery[]): Promise<Wrap<T> & Metadata & DBMetadata>;
    /**
     * Executes a query in the form of a template literal.
     *
     * All values/parameters will either be quoted and encoded or sent separately to the database server for processing,
     * depending on the actual database driver. Example:
     *
     * ```ts
     * const users = dbURI.query<User>[]>`select * from users where first_name = ${firstName}`;
     * ```
     *
     * See also {@link q}, {@link q.quote}, {@link q.raw}, {@link q.join}, {@link q.list}, {@link q.values} and
     * {@link q.assign} for handy utility functions.
     *
     * @template T            The actual type returned. Always an array.
     * @param    query        The query as a template string array.
     * @param    params       The query parameters. Values may be {@link DBQuery} instances or of any type supported by
     *                        the database.
     * @throws   {TypeError}  If one of the parameters is `undefined` or if the arguments are invalid.
     * @throws   {IOError}    On I/O errors.
     * @throws   {DBError}    On database/query errors.
     * @returns               An array of rows. The raw set is available as a {@link DBResult} array — of length 1 — via
     *                        {@link FIELDS} (from the DBMetadata).
     */
    override query<T = object[]>(query: TemplateStringsArray, ...params: (BasicTypes)[]): Promise<Wrap<T> & Metadata & DBMetadata>;
    /**
     * Executes a query in the form of a query string. The string may contain `{prop}` placeholders, which will then be
     * resolved against properties in `params`.
     *
     * All values/parameters will either be quoted and encoded or sent separately to the database server for processing,
     * depending on the actual database driver. Example:
     *
     * ```ts
     * const users = dbURI.query<User>[]>('select * from users where first_name = {name}', { name: firstName });
     * ```
     *
     * See also {@link q}, {@link q.quote}, {@link q.raw}, {@link q.join}, {@link q.list}, {@link q.values} and
     * {@link q.assign} for handy utility functions.
     *
     * @template T            The actual type returned. Always an array.
     * @param    query        The query, with `{prop}` placeholders for parameters.
     * @param    params       An record with parameters, used to look up placeholders from the query. Parameters may be
     *                        {@link DBQuery} instances themselves, or of any type supported by the database.
     * @throws   {TypeError}  If one of the parameters is `undefined` or if the arguments are invalid.
     * @throws   {IOError}    On I/O errors.
     * @throws   {DBError}    On database/query errors.
     * @returns               An array of rows. The raw set is available as a {@link DBResult} array — of length 1 — via
     *                        {@link FIELDS} (from the DBMetadata).
     */
    override query<T = object[]>(query: string, params: Params): Promise<Wrap<T> & Metadata & DBMetadata>;
    /**
     * Begins a transaction and evaluates the provided callback.
     *
     * If the callback returns successfully, the transaction is committed and this method returns the callback's return
     * value; if the callback throws, the transaction is rolled back and the exception is propagated.
     *
     * Transaction deadlocks are handled automatically by default. When the driver detects that a transaction was
     * aborted because of a deadlock, it waits a little based on the {@link DBTransactionParams.backoff} function, and
     * then invokes the callback again (the `retryCount` argument will be 1 on the first retry and so on), up to a
     * maximum of {@link DBTransactionParams.retries} times. Only then will the deadlock exception be propagated. To
     * this behaviour, set `retry` to 0.
     *
     * If this method is called recursively, *savepoints* will be created (and rolled back) instead of transactions, and
     * `params` will be *silently ignored*. The `retryCount` argument is set to `null` in this case.
     *
     * @template T            The return type of the callback.
     * @param    params       Transaction options, specifying the number of retries on deadlocks, the backoff strategey or
     *                        transaction isolation level.
     * @param    cb           The function to evaluate inside the transaction/savepoint.
     * @throws   {TypeError}  if the arguments are invalid.
     * @throws   {IOError}    On I/O errors.
     * @throws   {DBError}    On database/query errors.
     * @throws   {unknown}    Any exception thrown by `cb` is propagated.
     * @returns               Whatever `cb` returns.
     */
    override query<T>(params: DBTransactionParams, cb: DBCallback<T>): Promise<T>;
    /**
     * Begins a transaction and evaluates the provided callback.
     *
     * If the callback returns successfully, the transaction is committed and this method returns the callback's return
     * value; if the callback throws, the transaction is rolled back and the exception is propagated.
     *
     * Transaction deadlocks are handled automatically. When the driver detects that a transaction was aborted because
     * of a deadlock, it waits a few hundred milliseconds, and then invokes the callback again (the `retryCount`
     * argument will be 1 on the first retry and so on), up to a maximum of 8 times. Only then will the deadlock
     * exception be propagated. The wait time is approximately doubled on each retry, up to around 12 seconds.
     *
     * If this method is called recursively, *savepoints* will be created (and rolled back) instead of transactions. The
     * `retryCount` argument is set to `null` in this case.
     *
     * @template T            The return type of the callback.
     * @param    cb           The function to evaluate inside the transaction/savepoint.
     * @throws   {TypeError}  if the arguments are invalid.
     * @throws   {IOError}    On I/O errors.
     * @throws   {DBError}    On database/query errors.
     * @throws   {unknown}    Any exception thrown by `cb` is propagated.
     * @returns               Whatever `cb` returns.
     */
    override query<T>(cb: DBCallback<T>): Promise<T>;
    override async query<T>(first: DBQuery | TemplateStringsArray | string | DBTransactionParams | DBCallback<T>, ...rest: unknown[]): Promise<unknown & Metadata & WithFields<DBResult>> {
        if (first instanceof DBQuery && rest.every((r) => r instanceof DBQuery)) {
            return this._session(async (conn) => toWrappedResult(await conn.query(first, ...rest)));
        } else if (isTemplateStringsLike(first)) {
            return this._session(async (conn) => toWrappedResult(await conn.query(q(first, ...rest))));
        } else if (typeof first === 'string' && rest.length === 1 && rest[0] !== null && typeof rest[0] === 'object') {
            return this._session(async (conn) => toWrappedResult(await conn.query(q(first, rest[0] as Params))));
        } else if (isDatabaseTransactionParams(first) && rest.length === 1 && isDBCallback<T & Metadata & WithFields<DBResult>>(rest[0])) {
            const cb = rest[0];
            return this._session(async (conn) => conn.transaction(first, cb), false /* Do not wrap CB exceptions */);
        } else if (isDBCallback<T & Metadata & WithFields<DBResult>>(first) && rest.length === 0) {
            return this._session(async (conn) => conn.transaction({}, first), false /* Do not wrap CB exceptions */);
        } else {
            throw new TypeError(`Invalid query() arguments.`);
        }
    }

    /**
     * Opens a *change data capture* channel to the database and returns a stream of change events.
     *
     * Example:
     *
     * ```ts
     * for await (const ev of dbURI.watch(q`listen foo`)) {
     *     console.log('New PostgreSQL notification', ev);
     * }
     * ```
     *
     * @template T          The type of events that will be emitted.
     * @param    query      The query that opens the change event stream.
     * @throws   {IOError}  On I/O errors.
     * @throws   {DBError}  On database/query errors.
     * @yields   {T}        Change events.
     * @returns             A stream of change events.
     */
    override watch<T extends object>(query: DBQuery): AsyncIterable<T & DBMetadata>;
    /**
     * Opens a *change data capture* channel to the database and returns a stream of change events.
     *
     * ```ts
     * for await (const ev of dbURI.watch`experimental changefeed FOR orders`) {
     *     console.log('New order from CockroachDB', ev);
     * }
     * ```
     *
     * @template T            The type of events that will be emitted.
     * @param    query        The query that opens the change event stream.
     * @param    params       The query parameters. Values may be {@link DBQuery} instances or of any type supported by
     *                        the database.
     * @throws   {TypeError}  If one of the parameters is `undefined` or if the arguments are invalid.
     * @throws   {IOError}    On I/O errors.
     * @throws   {DBError}    On database/query errors.
     * @yields   {T}          Change events.
     * @returns               A stream of change events.
     */
    override watch<T extends object>(query: TemplateStringsArray, ...params: unknown[]): AsyncIterable<T & DBMetadata>;
    /**
     * Opens a *change data capture* channel to the database and returns a stream of change events.
     *
     * ```ts
     * for await (const ev of dbURI.watch('experimental changefeed FOR orders', {})) {
     *     console.log('New order from CockroachDB', ev);
     * }
     * ```
     *
     * @template T            The type of events that will be emitted.
     * @param    query        The query that opens the change event stream, with `{prop}` placeholders for parameters.
     * @param    params       An record with parameters, used to look up placeholders from the query. Parameters may be
     *                        {@link DBQuery} instances themselves, or of any type supported by the database.
     * @throws   {TypeError}  If one of the parameters is `undefined` or if the arguments are invalid.
     * @throws   {IOError}    On I/O errors.
     * @throws   {DBError}    On database/query errors.
     * @yields   {T}          Change events.
     * @returns               A stream of change events.
     */
    override watch<T extends object>(query: string, params: Params): AsyncIterable<T & DBMetadata>;
    override async *watch<T extends object>(query: DBQuery | TemplateStringsArray | string, ...rest: unknown[]): AsyncIterable<unknown & DBMetadata> {
        const results = new Signal<AsyncIterable<DBResult>>();
        const barrier = new Barrier(2);
        const session = this._session(async (conn) => {
            if (!conn.watch) {
                throw new IOError(`URI ${this} does not support watch().`);
            }

            results.notify(conn.watch(query instanceof DBQuery ? query : q(query as any, ...rest)));
            await barrier.wait();
        }).catch(async (err) => {
            results.notify(new AsyncIteratorAdapter<DBResult>().throw(err));
            await barrier.wait();
        })

        try {
            return yield* mapped((results.value ?? await results.wait()), (v) => v.length === 1 ? v.toObject<T>() : v.toObjects<T>());
        }
        catch (err) {
            throw this._makeIOError(err);
        }
        finally {
            await barrier.wait();
            await session;
        }
    }

    /**
     * Shuts down the database connection pool.
     *
     * @throws {IOError}  On I/O errors.
     */
    override async close(): Promise<void> {
        try {
            const states = this._getBestSelector<DBSessionSelector>(this.selectors.session)?.states;

            if (states) {
                const database = states.database;
                delete states.database;
                await database?.close();
            }
        }
        catch (err) {
            throw this._makeIOError(err);
        }
    }

    private async _session<T>(cb: (connection: DBConnection) => Promise<T>, makeIOError = true): Promise<T> {
        try {
            let states = this._getBestSelector<DBSessionSelector>(this.selectors.session)?.states;

            if (!states) {
                states = Record();
                this.addSelector({ selector: { uri: this.href.replace(/#.*/, '') }, states });
            }

            if (!states.database) {
                const params = this._getBestSelector<DBParamsSelector>(this.selectors.params);
                states.database = await this._createDBConnectionPool(params ?? { params: {} });
            }

            return await states.database.session(cb);
        }
        catch (err) {
            throw makeIOError ? this._makeIOError(err) : err;
        }
    }
}
