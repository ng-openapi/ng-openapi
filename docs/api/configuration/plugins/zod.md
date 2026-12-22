---
description: "ZodPlugin: generate Zod schemas from your OpenAPI spec for runtime validation."
title: Zod Plugin
---

# `ZodPlugin`

The `ZodPlugin` generates Zod schemas for your OpenAPI models, allowing for runtime validation of data structures in
your Angular applications.

:::warning Beta Feature
This plugin is still in beta and may contain bugs. Please [report any issues](https://github.com/ng-openapi/ng-openapi/issues) you encounter.
:::

## Usage

```typescript
// openapi.config.ts
import { GeneratorConfig } from 'ng-openapi';
import { ZodPlugin } from '@ng-openapi/zod';

export default {
  plugins: [ZodPlugin], // top-level, not inside `options`
  ... // other configurations
} as GeneratorConfig;
```

## Component schemas

Each schema an operation references with `$ref` is generated once, in `validators/schemas.ts`, and the validators refer
to it by name:

```typescript
// validators/orders.validator.ts
import { orderSchema } from "./schemas";

export const getOrder200Response = orderSchema;
```

Import the validators from `validators/`, not from `schemas.ts`: that file is not part of the barrel export, and the
names in it depend on the plugin options. A schema gets a second version when the options or its read-only properties
make it differ between locations, such as `orderSchema` for responses and `orderWritableSchema` for request bodies.

### Recursive schemas

A schema that references itself, directly or through other schemas, is validated at every depth. For the common shapes
(trees, parents and children, nested filters) its TypeScript type is inferred as well. TypeScript cannot infer every
cycle, for example a map whose values are the map itself, or some cycles through nullable inline objects. Validation works
the same there, but the inferred type is `any`.

Schemas that are composed of each other are the exception: a base that lists its subtypes in `oneOf`, each of which
extends the base with `allOf`. Following that cycle would never end, so a subtype's validator checks the subtype's own
part and accepts any value in place of the base. Generation prints a warning that names the schemas.

## Notes

- Zod v3 is not supported.
