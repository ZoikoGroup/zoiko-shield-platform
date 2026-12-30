import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Test double for PrismaService covering the delegate calls the Addendum 01
 * reconciliation services make. It reads the real model definitions from
 * prisma/schemas, so column defaults, optional columns (read back as null),
 * @id / @unique / @@unique constraints (create throws P2002) and @updatedAt
 * behave as they do against PostgreSQL. $transaction runs its callback and
 * rolls every table back if it throws. It does not model row-level security
 * or concurrency: apps/shield-core/test/addendum01-durable-state.rls-spec.ts
 * covers those against a real database.
 */

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;

interface FieldDef {
  name: string;
  optional: boolean;
  list: boolean;
  defaultValue?: () => unknown;
  updatedAt: boolean;
}

interface ModelDef {
  name: string;
  fields: Map<string, FieldDef>;
  uniqueSets: string[][];
}

const SCHEMA_DIR = path.resolve(__dirname, '../../../../prisma/schemas');

let schemaCache: Map<string, ModelDef> | undefined;

function parseDefault(raw: string): (() => unknown) | undefined {
  const value = raw.trim();
  if (value === 'uuid()' || value === 'cuid()') return () => randomUUID();
  if (value === 'now()') return () => new Date();
  if (value === 'true') return () => true;
  if (value === 'false') return () => false;
  if (value === '[]') return () => [];
  if (/^-?\d+(\.\d+)?$/.test(value)) return () => Number(value);
  const quoted = /^"(.*)"$/.exec(value);
  if (quoted) return () => quoted[1];
  return undefined;
}

function loadSchema(): Map<string, ModelDef> {
  if (schemaCache) return schemaCache;
  const models = new Map<string, ModelDef>();
  for (const file of fs.readdirSync(SCHEMA_DIR)) {
    if (!file.endsWith('.prisma')) continue;
    const text = fs.readFileSync(path.join(SCHEMA_DIR, file), 'utf8');
    for (const match of text.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
      const [, name, body] = match;
      const fields = new Map<string, FieldDef>();
      const uniqueSets: string[][] = [];
      for (const rawLine of body.split('\n')) {
        const line = rawLine.replace(/\/\/.*$/, '').trim();
        if (!line) continue;
        const block = /^@@(?:unique|id)\(\[([^\]]+)\]/.exec(line);
        if (block) {
          uniqueSets.push(block[1].split(',').map((f) => f.trim()));
          continue;
        }
        if (line.startsWith('@@')) continue;
        const field = /^(\w+)\s+(\w+)(\[\])?(\?)?(.*)$/.exec(line);
        if (!field) continue;
        const [, fieldName, , list, optional, attrs] = field;
        if (/@relation\(/.test(attrs)) continue;
        const def = /@default\(((?:[^()]|\([^()]*\))*)\)/.exec(attrs);
        fields.set(fieldName, {
          name: fieldName,
          optional: Boolean(optional),
          list: Boolean(list),
          defaultValue: def ? parseDefault(def[1]) : undefined,
          updatedAt: /@updatedAt/.test(attrs),
        });
        if (/@id\b|@unique\b/.test(attrs)) uniqueSets.push([fieldName]);
      }
      models.set(name, { name, fields, uniqueSets });
    }
  }
  schemaCache = models;
  return models;
}

export class InMemoryUniqueConstraintError extends Error {
  readonly code = 'P2002';
  constructor(model: string, fields: string[]) {
    super(`Unique constraint failed on ${model}(${fields.join(', ')})`);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date || b instanceof Date) {
    return (
      a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
    );
  }
  if ((a === null || a === undefined) && (b === null || b === undefined)) {
    return true;
  }
  return a === b;
}

const FILTER_KEYS = new Set(['not', 'in', 'equals', 'lt', 'lte', 'gt', 'gte']);

function matchesFilter(
  value: unknown,
  filter: Record<string, unknown>,
): boolean {
  for (const [op, operand] of Object.entries(filter)) {
    const cmp = (x: unknown) =>
      x instanceof Date ? x.getTime() : (x as number);
    switch (op) {
      case 'equals':
        if (!sameValue(value, operand)) return false;
        break;
      case 'not':
        if (sameValue(value, operand)) return false;
        break;
      case 'in':
        if (!(operand as unknown[]).some((o) => sameValue(value, o)))
          return false;
        break;
      case 'lt':
        if (!(cmp(value) < cmp(operand))) return false;
        break;
      case 'lte':
        if (!(cmp(value) <= cmp(operand))) return false;
        break;
      case 'gt':
        if (!(cmp(value) > cmp(operand))) return false;
        break;
      case 'gte':
        if (!(cmp(value) >= cmp(operand))) return false;
        break;
    }
  }
  return true;
}

function matches(model: ModelDef, row: Row, where: Where = {}): boolean {
  for (const [key, condition] of Object.entries(where)) {
    if (!model.fields.has(key) && isPlainObject(condition)) {
      // Compound unique selector, e.g. { tenant_id_export_id: { ... } }.
      if (!matches(model, row, condition)) return false;
      continue;
    }
    if (
      isPlainObject(condition) &&
      Object.keys(condition).every((k) => FILTER_KEYS.has(k))
    ) {
      if (!matchesFilter(row[key], condition)) return false;
      continue;
    }
    if (!sameValue(row[key], condition)) return false;
  }
  return true;
}

function copyRow(row: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = Array.isArray(v)
      ? [...(v as unknown[])]
      : v instanceof Date
        ? new Date(v.getTime())
        : isPlainObject(v)
          ? JSON.parse(JSON.stringify(v))
          : v;
  }
  return out;
}

function project(row: Row, select?: Record<string, boolean>): Row {
  const copy = copyRow(row);
  if (!select) return copy;
  const out: Row = {};
  for (const [k, on] of Object.entries(select)) if (on) out[k] = copy[k];
  return out;
}

function sortRows(
  rows: Row[],
  orderBy?:
    Record<string, 'asc' | 'desc'> | Array<Record<string, 'asc' | 'desc'>>,
): Row[] {
  if (!orderBy) return rows;
  const keys = (Array.isArray(orderBy) ? orderBy : [orderBy]).flatMap((o) =>
    Object.entries(o),
  );
  const val = (v: unknown) => (v instanceof Date ? v.getTime() : v) as number;
  return [...rows].sort((a, b) => {
    for (const [key, dir] of keys) {
      const x = val(a[key]);
      const y = val(b[key]);
      if (x === y) continue;
      const order = x < y ? -1 : 1;
      return dir === 'desc' ? -order : order;
    }
    return 0;
  });
}

function applyData(model: ModelDef, row: Row, data: Row): void {
  for (const [key, value] of Object.entries(data)) {
    if (isPlainObject(value) && 'push' in value) {
      const current = (row[key] as unknown[] | null) ?? [];
      const pushed = value.push;
      row[key] = [...current, ...(Array.isArray(pushed) ? pushed : [pushed])];
    } else if (isPlainObject(value) && 'increment' in value) {
      row[key] = ((row[key] as number) ?? 0) + (value.increment as number);
    } else if (isPlainObject(value) && 'set' in value) {
      row[key] = value.set;
    } else {
      row[key] = value;
    }
  }
  for (const field of model.fields.values()) {
    if (field.updatedAt) row[field.name] = new Date();
  }
}

export interface InMemoryPrisma {
  /** Every row currently stored, by model name. */
  readonly tables: Map<string, Row[]>;
  /** SQL text of every $executeRaw call, e.g. advisory locks taken. */
  readonly rawStatements: string[];
  [delegate: string]: unknown;
}

export function createInMemoryPrisma(): InMemoryPrisma {
  const schema = loadSchema();
  const tables = new Map<string, Row[]>();
  const rawStatements: string[] = [];

  const rowsOf = (name: string): Row[] => {
    let rows = tables.get(name);
    if (!rows) {
      rows = [];
      tables.set(name, rows);
    }
    return rows;
  };

  const conflict = (model: ModelDef, candidate: Row, ignore?: Row) => {
    for (const set of model.uniqueSets) {
      const clash = rowsOf(model.name).some(
        (row) =>
          row !== ignore &&
          set.every(
            (f) =>
              candidate[f] !== null &&
              candidate[f] !== undefined &&
              sameValue(row[f], candidate[f]),
          ),
      );
      if (clash) return set;
    }
    return null;
  };

  const build = (model: ModelDef, data: Row): Row => {
    const row: Row = {};
    for (const field of model.fields.values()) {
      if (data[field.name] !== undefined) continue;
      if (field.defaultValue) row[field.name] = field.defaultValue();
      else if (field.updatedAt) row[field.name] = new Date();
      else if (field.optional) row[field.name] = null;
      else if (field.list) row[field.name] = [];
    }
    for (const [k, v] of Object.entries(data)) {
      row[k] = Array.isArray(v) ? [...(v as unknown[])] : v;
    }
    return row;
  };

  const delegateFor = (model: ModelDef) => {
    const insert = (data: Row): Row => {
      const row = build(model, data);
      const clash = conflict(model, row);
      if (clash) throw new InMemoryUniqueConstraintError(model.name, clash);
      rowsOf(model.name).push(row);
      return row;
    };
    const findAll = (where?: Where) =>
      rowsOf(model.name).filter((row) => matches(model, row, where));

    return {
      create: async ({
        data,
        select,
      }: {
        data: Row;
        select?: Record<string, boolean>;
      }) => project(insert(data), select),
      createMany: async ({
        data,
        skipDuplicates,
      }: {
        data: Row[];
        skipDuplicates?: boolean;
      }) => {
        let count = 0;
        for (const item of data) {
          try {
            insert(item);
            count += 1;
          } catch (error) {
            if (!(
              skipDuplicates && error instanceof InMemoryUniqueConstraintError
            )) {
              throw error;
            }
          }
        }
        return { count };
      },
      findUnique: async ({
        where,
        select,
      }: {
        where: Where;
        select?: Record<string, boolean>;
      }) => {
        const row = findAll(where)[0];
        return row ? project(row, select) : null;
      },
      findFirst: async ({
        where,
        orderBy,
        select,
      }: {
        where?: Where;
        orderBy?: Record<string, 'asc' | 'desc'>;
        select?: Record<string, boolean>;
      } = {}) => {
        const row = sortRows(findAll(where), orderBy)[0];
        return row ? project(row, select) : null;
      },
      findMany: async ({
        where,
        orderBy,
        select,
      }: {
        where?: Where;
        orderBy?: Record<string, 'asc' | 'desc'>;
        select?: Record<string, boolean>;
      } = {}) =>
        sortRows(findAll(where), orderBy).map((r) => project(r, select)),
      count: async ({ where }: { where?: Where } = {}) => findAll(where).length,
      update: async ({ where, data }: { where: Where; data: Row }) => {
        const row = findAll(where)[0];
        if (!row) {
          throw Object.assign(
            new Error(`${model.name} record to update not found`),
            {
              code: 'P2025',
            },
          );
        }
        const next = { ...row };
        applyData(model, next, data);
        const clash = conflict(model, next, row);
        if (clash) throw new InMemoryUniqueConstraintError(model.name, clash);
        Object.assign(row, next);
        return copyRow(row);
      },
      updateMany: async ({ where, data }: { where?: Where; data: Row }) => {
        const rows = findAll(where);
        for (const row of rows) applyData(model, row, data);
        return { count: rows.length };
      },
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: Where;
        create: Row;
        update: Row;
      }) => {
        const row = findAll(where)[0];
        if (!row) return copyRow(insert(create));
        applyData(model, row, update);
        return copyRow(row);
      },
      deleteMany: async ({ where }: { where?: Where } = {}) => {
        const all = rowsOf(model.name);
        const kept = all.filter((row) => !matches(model, row, where));
        const count = all.length - kept.length;
        tables.set(model.name, kept);
        return { count };
      },
    };
  };

  const delegates = new Map<string, ReturnType<typeof delegateFor>>();
  const client: InMemoryPrisma = new Proxy(
    { tables, rawStatements } as InMemoryPrisma,
    {
      get(target, prop) {
        if (typeof prop !== 'string') return undefined;
        if (prop in target) return target[prop];
        if (prop === 'then') return undefined;
        if (prop === '$executeRaw') {
          return async (strings: TemplateStringsArray) => {
            rawStatements.push(strings.join('?'));
            return 0;
          };
        }
        if (prop === '$transaction') {
          return async (arg: unknown) => {
            if (Array.isArray(arg)) return Promise.all(arg);
            const snapshot = new Map(
              [...tables.entries()].map(([k, rows]) => [k, rows.map(copyRow)]),
            );
            try {
              return await (arg as (tx: InMemoryPrisma) => Promise<unknown>)(
                client,
              );
            } catch (error) {
              tables.clear();
              for (const [k, rows] of snapshot) tables.set(k, rows);
              throw error;
            }
          };
        }
        const modelName = prop.charAt(0).toUpperCase() + prop.slice(1);
        const model = schema.get(modelName);
        if (!model) return undefined;
        let delegate = delegates.get(modelName);
        if (!delegate) {
          delegate = delegateFor(model);
          delegates.set(modelName, delegate);
        }
        return delegate;
      },
    },
  );
  return client;
}
