import { emitObjectKey, escapeSingleQuoted, quoteLiteral, pascalCase, SwaggerDefinition, TypeMappingConfig } from "@ng-openapi/shared";
import { BuildOptions, ZodPluginOptions } from "./utils/types";
import { isReferenceObject } from "./utils/is-reference-object";
import { resolveSchemaType } from "./utils/resolve-schema-type";
import { ZodComponentSchemas } from "./zod-component-schemas";

export class ZodSchemaBuilder {
    private config: TypeMappingConfig;
    private options: ZodPluginOptions;
    private components: ZodComponentSchemas;

    /** The component consts the built expressions name, for the import of the file they go into. */
    readonly importedSchemas = new Set<string>();

    constructor(config: TypeMappingConfig, options: ZodPluginOptions, components: ZodComponentSchemas) {
        this.config = config;
        this.options = options;
        this.components = components;
    }

    buildSchema(
        schema: SwaggerDefinition | { $ref: string },
        name: string,
        buildOptions: BuildOptions = {},
    ): string {
        if (isReferenceObject(schema)) {
            return this.buildReference(schema.$ref, buildOptions);
        }

        return this.describe(this.applyPresence(this.buildType(schema, name, buildOptions), schema, buildOptions), schema);
    }

    /** An array schema whose items are the validator `item`. */
    buildArrayOf(item: string, schema: SwaggerDefinition, buildOptions: BuildOptions): string {
        return this.describe(this.applyPresence(this.arrayOf(item, schema), schema, buildOptions), schema);
    }

    /**
     * A `$ref` as the identifier of the component's const.
     *
     * Inside the schema it refers to, that const is not initialized yet, so the
     * reference has to be deferred: by the getter the enclosing property becomes
     * or, where there is no property (`additionalProperties`, a union member, an
     * array item), by `z.lazy`. TypeScript infers a type through the getter but
     * not through `z.lazy`, so the const holding the latter needs an annotation.
     */
    private buildReference(ref: string, buildOptions: BuildOptions): string {
        const resolved = this.components.resolve(ref);
        if (!resolved) {
            return this.applyPresence("z.any()", {}, buildOptions);
        }

        const { name, schema } = resolved;
        const { owner, composition } = buildOptions;
        if (owner && composition && this.components.closesComposition(owner.name, name, composition)) {
            return this.applyPresence("z.any()", schema, buildOptions);
        }

        const component = this.components.get(name, buildOptions, (options) =>
            this.describe(this.buildType(schema, name, options), schema),
        );

        let reference = component.identifier;
        if (!buildOptions.owner) {
            this.importedSchemas.add(component.identifier);
        } else if (!component.complete) {
            if (buildOptions.property) {
                buildOptions.property.recursive = true;
            } else {
                buildOptions.owner.untyped = true;
                reference = `z.lazy(() => ${component.identifier})`;
            }
        }

        // The const carries the description, but a wrapper around it does not.
        const present = this.applyPresence(reference, schema, buildOptions);
        return present === reference ? reference : this.describe(present, schema);
    }

    /** The schema itself, without what depends on where it is used: optional, nullable, default. */
    private buildType(schema: SwaggerDefinition, name: string, buildOptions: BuildOptions): string {
        // Handle readOnly removal for request bodies
        if (buildOptions.removeReadOnly && schema.properties) {
            schema = this.removeReadOnlyProperties(schema);
        }

        switch (resolveSchemaType(schema)) {
            case "string":
                return this.buildStringSchema(schema, buildOptions);
            case "number":
            case "integer":
                return this.buildNumberSchema(schema, buildOptions);
            case "boolean":
                return this.buildBooleanSchema(schema, buildOptions);
            case "array":
                return this.buildArraySchema(schema, name, buildOptions);
            case "object":
                return this.buildObjectSchema(schema, name, buildOptions);
            default:
                return "z.any()";
        }
    }

    /** Handles nullable, optional, and default values. */
    private applyPresence(zodSchema: string, schema: SwaggerDefinition, buildOptions: BuildOptions): string {
        const nullable = schema.nullable || (Array.isArray(schema.type) && schema.type.includes("null"));

        if (!buildOptions.required && schema.default !== undefined) {
            return `${zodSchema}.default(${this.generateDefaultValue(schema.default)})`;
        }
        if (!buildOptions.required && nullable) {
            return `${zodSchema}.nullish()`;
        }
        if (nullable) {
            return `${zodSchema}.nullable()`;
        }
        return buildOptions.required ? zodSchema : `${zodSchema}.optional()`;
    }

    private describe(zodSchema: string, schema: SwaggerDefinition): string {
        // Typed, not merely truthy: a description is untrusted JSON and nothing
        // schema-validates it, so `"description": 42` reaches here and threw a
        // raw TypeError out of the whole run.
        if (typeof schema.description === "string" && schema.description) {
            return `${zodSchema}.describe('${escapeSingleQuoted(schema.description)}')`;
        }
        return zodSchema;
    }

    private buildStringSchema(schema: SwaggerDefinition, buildOptions: BuildOptions): string {
        // Handle enums
        if (schema.enum && schema.enum.every((v) => typeof v === "string")) {
            const enumValues = schema.enum.map((v) => emitEnumMember(v)).join(", ");
            return `z.enum([${enumValues}])`;
        }

        // Handle format
        if (schema.format) {
            switch (schema.format) {
                case "date":
                    if (this.config.options?.dateType === "Date") {
                        return buildOptions.coerce ? "z.coerce.date()" : "z.date()";
                    }
                    return buildOptions.coerce ? "z.coerce.string().date()" : "z.string().date()";
                case "date-time": {
                    if (this.config.options?.dateType === "Date") {
                        return buildOptions.coerce ? "z.coerce.date()" : "z.date()";
                    }
                    const datetimeOptions = this.options.dateTime ? `, ${JSON.stringify(this.options.dateTime)}` : "";
                    return buildOptions.coerce
                        ? `z.coerce.string().datetime(${datetimeOptions})`
                        : `z.string().datetime(${datetimeOptions})`;
                }
                case "time": {
                    const timeOptions = this.options.time ? `, ${JSON.stringify(this.options.time)}` : "";
                    return buildOptions.coerce
                        ? `z.coerce.string().time(${timeOptions})`
                        : `z.string().time(${timeOptions})`;
                }
                case "email":
                    return buildOptions.coerce ? "z.coerce.string().email()" : "z.string().email()";
                case "uri":
                case "url":
                case "hostname":
                    return buildOptions.coerce ? "z.coerce.string().url()" : "z.string().url()";
                case "uuid":
                    return buildOptions.coerce ? "z.coerce.string().uuid()" : "z.string().uuid()";
                case "binary":
                    return "z.instanceof(File)";
            }
        }

        let zodString = buildOptions.coerce ? "z.coerce.string()" : "z.string()";

        // Add constraints
        if (typeof schema.minLength === "number" && Number.isFinite(schema.minLength)) {
            zodString += `.min(${schema.minLength})`;
        }
        if (typeof schema.maxLength === "number" && Number.isFinite(schema.maxLength)) {
            zodString += `.max(${schema.maxLength})`;
        }
        if (typeof schema.pattern === "string") {
            // escapeRegex doubled backslashes but left quotes alone, so a
            // pattern containing one closed the literal.
            zodString += `.regex(new RegExp(${quoteLiteral(stripRegexDelimiters(schema.pattern))}))`;
        }

        return zodString;
    }

    private buildNumberSchema(schema: SwaggerDefinition, buildOptions: BuildOptions): string {
        // Handle enums
        if (schema.enum) {
            if (schema.enum.length === 1) {
                return `z.literal(${schema.enum[0]})`;
            }
            const literals = schema.enum.map((v) => `z.literal(${v})`).join(", ");
            return `z.union([${literals}])`;
        }

        let zodNumber = buildOptions.coerce ? "z.coerce.number()" : "z.number()";

        // Add constraints
        if (typeof schema.minimum === "number" && Number.isFinite(schema.minimum)) {
            zodNumber += `.min(${schema.minimum})`;
        }
        if (typeof schema.maximum === "number" && Number.isFinite(schema.maximum)) {
            zodNumber += `.max(${schema.maximum})`;
        }
        if (typeof schema.multipleOf === "number" && Number.isFinite(schema.multipleOf)) {
            zodNumber += `.multipleOf(${schema.multipleOf})`;
        }
        if (schema.type === "integer") {
            zodNumber += ".int()";
        }

        return zodNumber;
    }

    private buildBooleanSchema(schema: SwaggerDefinition, buildOptions: BuildOptions): string {
        if (schema.enum) {
            if (schema.enum.length === 1) {
                return `z.literal(${schema.enum[0]})`;
            }
            const literals = schema.enum.map((v) => `z.literal(${v})`).join(", ");
            return `z.union([${literals}])`;
        }

        return buildOptions.coerce ? "z.coerce.boolean()" : "z.boolean()";
    }

    private buildArraySchema(
        schema: SwaggerDefinition,
        name: string,
        buildOptions: BuildOptions,
    ): string {
        if (!schema.items) {
            return "z.array(z.any())";
        }

        const itemSchema = this.buildSchema(schema.items as SwaggerDefinition | { $ref: string }, `${name}Item`, {
            ...buildOptions,
            required: true,
            composition: undefined,
        });

        return this.arrayOf(itemSchema, schema);
    }

    private arrayOf(item: string, schema: SwaggerDefinition): string {
        let zodArray = `z.array(${item})`;

        // Add constraints
        if (typeof schema.minItems === "number" && Number.isFinite(schema.minItems)) {
            zodArray += `.min(${schema.minItems})`;
        }
        if (typeof schema.maxItems === "number" && Number.isFinite(schema.maxItems)) {
            zodArray += `.max(${schema.maxItems})`;
        }

        return zodArray;
    }

    private buildObjectSchema(
        schema: SwaggerDefinition,
        name: string,
        buildOptions: BuildOptions,
    ): string {
        // Handle allOf, oneOf, anyOf
        if (schema.allOf) {
            const composition = buildOptions.composition && "allOf";
            const schemas = schema.allOf.map((s) =>
                this.buildSchema(s, name, { ...buildOptions, required: true, composition }),
            );
            if (schemas.length === 1) {
                return schemas[0];
            }
            return schemas.reduce((acc, curr) => {
                if (!acc) return curr;
                return `${acc}.and(${curr})`;
            }, "");
        }

        if (schema.oneOf || schema.anyOf) {
            const composition = buildOptions.composition === "root" ? "union" : buildOptions.composition;
            const schemas = (schema.oneOf || schema.anyOf || []).map((s) =>
                this.buildSchema(s, name, { ...buildOptions, required: true, composition }),
            );
            if (schemas.length === 1) {
                return schemas[0];
            }
            return `z.union([${schemas.join(", ")}])`;
        }

        // Handle additionalProperties
        if (schema.additionalProperties) {
            const valueSchema =
                typeof schema.additionalProperties === "boolean"
                    ? "z.any()"
                    : this.buildSchema(schema.additionalProperties, `${name}Value`, {
                          ...buildOptions,
                          required: true,
                          composition: undefined,
                      });
            return `z.record(z.string(), ${valueSchema})`;
        }

        // Handle properties
        if (schema.properties) {
            const properties: string[] = [];

            for (const [propName, propSchema] of Object.entries(schema.properties)) {
                const isRequired = schema.required?.includes(propName) || false;
                const property = { recursive: false };
                const propZodSchema = this.buildSchema(
                    propSchema as SwaggerDefinition | { $ref: string },
                    `${name}${pascalCase(propName)}`,
                    { ...buildOptions, required: isRequired, property, composition: undefined },
                );
                // Computed key: see zod-schema.generator.ts — a "__proto__"
                // property key mutates the prototype instead of being a key.
                const key = emitObjectKey(propName);
                properties.push(
                    property.recursive ? `  get ${key}() { return ${propZodSchema}; }` : `  ${key}: ${propZodSchema}`,
                );
            }

            // Not `z.object(...).strict()`: that reads the shape right away, and
            // with it the getter of a recursive property, before the const the
            // getter returns is initialized.
            const factory = buildOptions.strict ? "z.strictObject" : "z.object";
            return `${factory}({\n${properties.join(",\n")}\n})`;
        }

        return "z.object({})";
    }

    private removeReadOnlyProperties(schema: SwaggerDefinition): SwaggerDefinition {
        if (!schema.properties) {
            return schema;
        }

        const filtered = { ...schema };
        filtered.properties = Object.entries(schema.properties).reduce<Record<string, SwaggerDefinition>>(
            (acc, [key, value]) => {
                if (!value.readOnly) {
                    acc[key] = value;
                }
                return acc;
            },
            {},
        );

        return filtered;
    }

    /**
     * A default value as a zod `.default(...)` literal.
     *
     * Recursive, because a default is arbitrary JSON: object keys are spec text
     * and went into the literal raw (`{ my-key: 1 }` is a syntax error, a
     * `__proto__` key is the setter), and nested values went through
     * `String()`, which emits `[object Object]` into source. Not
     * `emitEnumMember`: that helper serializes an unknown value as a *string*
     * because a z.enum member must be one, which turned `default: ["x", null]`
     * into `['x', 'null']`.
     */
    private generateDefaultValue(defaultValue: unknown): string {
        if (typeof defaultValue === "string") {
            return quoteLiteral(defaultValue);
        }
        if (typeof defaultValue === "boolean" || (typeof defaultValue === "number" && Number.isFinite(defaultValue))) {
            return String(defaultValue);
        }
        if (defaultValue === null) {
            return "null";
        }
        if (Array.isArray(defaultValue)) {
            return `[${defaultValue.map((item) => this.generateDefaultValue(item)).join(", ")}]`;
        }
        if (typeof defaultValue === "object") {
            const entries = Object.entries(defaultValue)
                .map(([key, value]) => `${emitObjectKey(key)}: ${this.generateDefaultValue(value)}`)
                .join(", ");
            return `{ ${entries} }`;
        }
        return "undefined";
    }

}
/** Strips the `/.../` delimiters some specs wrap a pattern in. */
function stripRegexDelimiters(pattern: string): string {
    return pattern.replace(/^\/|\/$/g, "");
}

/**
 * An enum member as a zod literal.
 *
 * Enum values are untrusted JSON: `String(v)` of an object emitted
 * `[object Object]` straight into the source, and of a crafted string put the
 * value in expression position. Strings are quoted, finite numbers and booleans
 * pass through, and anything else becomes its JSON form as a string.
 */
function emitEnumMember(value: unknown): string {
    if (typeof value === "string") {
        return quoteLiteral(value);
    }
    if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
        return String(value);
    }
    return quoteLiteral(JSON.stringify(value) ?? String(value));
}
