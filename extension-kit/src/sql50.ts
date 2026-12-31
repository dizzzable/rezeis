// Developer syntax only. No SQL string or expression crosses the package
// boundary. The resulting operation still needs normal schema validation.
type SqlParam50 = string | number | boolean | null | { arg: number } | { fact: string };
const invalid = (): never => { throw new Error('SDK50_SQL_INVALID'); };

export function parseSql50(sql: string, params: readonly SqlParam50[] = [], fullstack = false) {
  if (typeof sql !== 'string' || sql.length > 4096 || !Array.isArray(params) || params.length > (fullstack ? 65 : 32)) invalid();
  const tokens: string[] = [];
  const lexer = /\s+|[A-Za-z_][A-Za-z_0-9]*|\$[1-9][0-9]*|[1-9][0-9]*|[()=,*]/y;
  while (lexer.lastIndex < sql.length) {
    const token = lexer.exec(sql)?.[0] ?? invalid();
    if (token.trim()) tokens.push(token);
  }
  let at = 0;
  const used = new Set<number>();
  const take = (key: string) => {
    if (tokens[at]?.toUpperCase() !== key) return false;
    at++;
    return true;
  };
  const need = (key: string) => { if (!take(key)) invalid(); };
  const name = () => {
    const key = tokens[at++] ?? invalid();
    if (!/^[a-z][a-z0-9_]{0,30}$/.test(key) || ['constructor', 'prototype', 'principal'].includes(key)) invalid();
    return key;
  };
  const param = (): SqlParam50 => {
    const token = tokens[at++] ?? invalid();
    if (!/^\$[1-9][0-9]?$/.test(token)) invalid();
    const index = Number(token.slice(1)) - 1;
    if (index >= params.length || params[index] === undefined) invalid();
    used.add(index);
    return params[index];
  };
  const pairs = (separator: string) => {
    const fields: Record<string, SqlParam50> = {};
    do {
      const key = name();
      if (Object.prototype.hasOwnProperty.call(fields, key)) invalid();
      need('=');
      fields[key] = param();
    } while (take(separator));
    return fields;
  };
  const idOnly = () => {
    need('WHERE');
    if (name() !== 'id') invalid();
    need('=');
    return param();
  };
  const finish = <T>(op: T) => {
    if (at !== tokens.length || used.size !== params.length) invalid();
    return op;
  };
  if (take('SELECT')) {
    need('*');
    need('FROM');
    const table = name();
    const where = take('WHERE') ? pairs('AND') : undefined;
    if (where && Object.keys(where).length === 1 && 'id' in where && at === tokens.length)
      return finish({ op: 'get' as const, table, id: where.id });
    const result: { op: 'list'; table: string; where?: Record<string, SqlParam50>;
      orderBy?: string; desc?: boolean; limit?: number } = { op: 'list', table, ...(where && { where }) };
    if (take('ORDER')) {
      need('BY');
      result.orderBy = name();
      if (take('DESC')) result.desc = true;
      else take('ASC');
    }
    if (take('LIMIT')) {
      const token = tokens[at++] ?? invalid();
      if (!/^(?:[1-9][0-9]?|100)$/.test(token)) invalid();
      result.limit = Number(token);
    }
    return finish(result);
  }
  if (take('UPSERT')) {
    need('INTO');
    const table = name();
    need('(');
    const keys: string[] = [];
    do {
      const key = name();
      if (keys.includes(key)) invalid();
      keys.push(key);
    } while (take(','));
    need(')');
    if (!keys.includes('id') || keys.length < 2 || keys.length > (fullstack ? 65 : 17)) invalid();
    need('VALUES');
    need('(');
    const fields: Record<string, SqlParam50> = {};
    for (const [i, key] of keys.entries()) {
      if (i) need(',');
      fields[key] = param();
    }
    need(')');
    const { id, ...values } = fields;
    return finish({ op: 'put' as const, table, id, values });
  }
  if (take('UPDATE')) {
    const table = name();
    need('SET');
    const values = pairs(',');
    if ('id' in values) invalid();
    return finish({ op: 'patch' as const, table, id: idOnly(), values });
  }
  if (take('DELETE')) {
    need('FROM');
    return finish({ op: 'delete' as const, table: name(), id: idOnly() });
  }
  return invalid();
}
