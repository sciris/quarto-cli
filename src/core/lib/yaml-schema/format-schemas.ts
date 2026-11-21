/*
* format-schemas.ts
*
* Functions to define JSON Schemas for quarto formats
*
* Copyright (C) 2022 Posit Software, PBC
*
*/

import { expandFormatAliases } from "./format-aliases.ts";

import {
  objectRefSchemaFromContextGlob,
  SchemaField,
  schemaFromField,
} from "./from-yaml.ts";

import {
  anyOfSchema as anyOfS,
  enumSchema as enumS,
} from "../yaml-schema/common.ts";

import { Schema } from "./types.ts";

// Which formats a field applies to depends only on the field, but it's
// checked once per format (~70 of them), so work it out once per field.
interface FormatFilter {
  disabled: Set<string>;
  enabled: Set<string> | undefined;
}
const fieldFormatFilters = new WeakMap<SchemaField, FormatFilter | null>();

function fieldFormatFilter(field: SchemaField): FormatFilter | null {
  let result = fieldFormatFilters.get(field);
  if (result !== undefined) {
    return result;
  }
  const schema = schemaFromField(field);
  const formats = (schema && schema.tags && schema.tags.formats) as
    | string[]
    | undefined;
  if (formats === undefined) {
    result = null;
  } else {
    const disabled = formats.filter((f) => f.startsWith("!")).map((f) =>
      f.slice(1)
    );
    const enabled = formats.filter((f) => !f.startsWith("!"));
    result = {
      disabled: new Set(disabled.length > 0 ? expandFormatAliases(disabled) : []),
      enabled: enabled.length > 0
        ? new Set(expandFormatAliases(enabled))
        : undefined,
    };
  }
  fieldFormatFilters.set(field, result);
  return result;
}

function useField(field: SchemaField, format: string) {
  const filter = fieldFormatFilter(field);
  if (filter === null) {
    return true;
  }
  if (filter.disabled.has(format)) {
    return false;
  }
  if (filter.enabled !== undefined && !filter.enabled.has(format)) {
    return false;
  }
  return true;
}

// FIXME who's using this thing that isn't behind a defineCached call?
export function getFormatSchema(format: string): Schema {
  const schema = objectRefSchemaFromContextGlob(
    "document-*",
    (field: SchemaField) => useField(field, format),
  );

  return anyOfS(schema, enumS("default"));
}
